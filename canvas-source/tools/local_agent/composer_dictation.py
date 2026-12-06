"""Transcribe bounded in-memory mono PCM clips with an installed Windows Desktop recognizer."""
import asyncio
import functools
import io
import os
import subprocess
import wave
from pathlib import Path

from fastapi import HTTPException

HELPER = Path(__file__).with_name('dictation') / 'WindowsDictation.exe'
RATE = 16000
MAX_SECONDS = 300
MAX_BYTES = 44 + RATE * 2 * MAX_SECONDS
WORKERS = asyncio.Semaphore(2)


@functools.lru_cache(maxsize=1)
def languages():
    if os.name != 'nt' or not HELPER.is_file():
        return ()
    try:
        data = subprocess.check_output([str(HELPER), '--languages'], timeout=5,
                                       creationflags=subprocess.CREATE_NO_WINDOW, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return ()
    return tuple(data.decode('utf-8-sig').split())


async def transcribe(request, language):
    available = await asyncio.to_thread(languages)
    if not available or language not in available:
        raise HTTPException(503, '此电脑没有所选语言的 Windows 离线听写引擎。')
    if request.headers.get('content-type','').split(';')[0] != 'audio/wav':
        raise HTTPException(415, '请使用单声道 PCM WAV 音频。')
    if WORKERS.locked():
        raise HTTPException(429, '本地听写正在处理另一段录音，请稍后重试。')
    async with WORKERS:
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, '录音超过五分钟。')
            data.extend(chunk)
        try:
            with wave.open(io.BytesIO(data)) as source:
                count = source.getnframes()
                if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, RATE) or not 0 < count <= RATE * MAX_SECONDS:
                    raise ValueError()
                pcm = source.readframes(count)
                if len(pcm) != count * 2:
                    raise ValueError()
        except (EOFError, wave.Error, ValueError):
            raise HTTPException(400, '录音格式不正确，请重新听写。') from None
        clean = io.BytesIO()
        with wave.open(clean, 'wb') as target:
            target.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
            target.writeframes(pcm)
        proc = subprocess.Popen([str(HELPER), language], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        task = asyncio.create_task(asyncio.to_thread(proc.communicate,clean.getvalue()))
        loop = asyncio.get_running_loop()
        expires = loop.time() + 30 + count / RATE
        try:
            while not task.done():
                if await request.is_disconnected():
                    raise HTTPException(499, '听写已取消。')
                if loop.time() >= expires:
                    raise HTTPException(504, '本地转写超时，可以重试这段录音。')
                await asyncio.wait({task}, timeout=.25)
            output, _ = task.result()
        finally:
            if proc.returncode is None:
                proc.kill()
            await asyncio.gather(task,return_exceptions=True)
        if proc.returncode:
            raise HTTPException(503, 'Windows 听写引擎未完成转写，可以重试这段录音。')
        return {'text':output.decode('utf-8-sig').strip()}
