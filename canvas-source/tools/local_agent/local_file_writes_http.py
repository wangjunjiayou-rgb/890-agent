"""Optional receipts on existing writes; no new file authority or writer."""
import asyncio
import logging

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .local_file_writes import LocalFileWrites, WriteReceiptError


HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}


async def save_response(writes, request, owner, data, legacy_run, function, *args):
    if 'write_request' not in data:
        return await legacy_run(function, *args)
    if writes is None:
        raise HTTPException(503, 'write_receipts_unavailable')
    return await writes.run(request, owner, data, function, args)


class LocalFileWriteRoutes:
    def __init__(self, converted, ledger=None, proofs=None):
        self.ledger = ledger or LocalFileWrites()
        self.converted = converted
        self.pending = set()
        self.proofs = proofs

    @property
    def epoch(self):
        return self.ledger.epoch

    def busy_tasks(self):
        return self.ledger.busy_tasks()

    def status(self):
        return self.ledger.status()

    @property
    def runtime_instance(self):
        return self.proofs.runtime_instance if self.proofs is not None else None

    async def run(self, request, owner, value, function, args):
        if request.query_params:
            raise HTTPException(400, 'invalid_write_query')
        data = {key: item for key, item in value.items() if key != 'write_request'}
        try:
            row, fresh = self.ledger.admit(owner, value['write_request'],
                [request.method, request.url.path], data)
        except WriteReceiptError as error:
            if error.receipt is not None:
                return JSONResponse({'detail': str(error), 'write_receipt': error.receipt}, status_code=error.status, headers=HEADERS)
            raise HTTPException(error.status, str(error)) from None
        if not fresh:
            return JSONResponse({'write_receipt': self.ledger.present(row), 'replayed': True}, headers=HEADERS)

        async def dispatch():
            try:
                return await asyncio.to_thread(self.ledger.execute, row, function, args, data['content'])
            except asyncio.CancelledError:
                # Cancellation of an await cannot prove that executor work did
                # not start. The actual worker remains the settled authority.
                raise
            except BaseException:
                self.ledger.scheduling_failed(row)
                raise

        coroutine = dispatch()
        try:
            operation = asyncio.create_task(coroutine)
        except BaseException:
            coroutine.close()
            self.ledger.scheduling_failed(row)
            raise
        self.pending.add(operation)
        def completed(task):
            self.pending.discard(task)
            if not task.cancelled():
                task.exception()
        operation.add_done_callback(completed)
        try:
            result = await asyncio.shield(operation)
            if type(result) is not dict:
                raise ValueError('文件保存结果无效，请核对原操作回执。')
            return JSONResponse({**result, 'write_receipt': self.ledger.present(row)}, headers=HEADERS)
        except Exception as error:
            raise self.converted(error) from None

    async def shutdown(self):
        self.ledger.stop()
        # Do not occupy the executor with a blocking drain: accepted operations
        # may still be queued for that same executor. Never clear live grants
        # while a worker remains unresolved, even if its HTTP task was cancelled.
        while self.busy_tasks():
            await asyncio.sleep(.01)
        if self.pending:
            await asyncio.gather(*(asyncio.shield(task) for task in list(self.pending)), return_exceptions=True)
        if self.proofs is not None:
            try:
                await asyncio.to_thread(self.proofs.record, self.ledger)
            except Exception:
                # Failure to persist proof must not be reported as a completed
                # marker, nor prevent subsequent grant cleanup during shutdown.
                logging.getLogger(__name__).warning('Local file write drain proof could not be stored.')


def install_local_file_write_routes(router, user, converted, *, ledger=None, proofs=None):
    writes = LocalFileWriteRoutes(converted, ledger, proofs)

    @router.get('/file-writes/outcome')
    async def outcome(request: Request):
        owner = user(request)
        keys = {'write_epoch', 'request_id', 'client_id', 'page_id', 'view_id'}
        query = request.query_params
        if set(query) != keys or any(len(query.getlist(key)) != 1 for key in keys):
            raise HTTPException(400, 'invalid_write_query')
        try:
            value = writes.ledger.query(owner, query['write_epoch'], query['request_id'],
                {key: query[key] for key in ('client_id', 'page_id', 'view_id')})
        except WriteReceiptError as error:
            if error.status == 404 and writes.proofs is not None:
                proof = await asyncio.to_thread(writes.proofs.query, query['write_epoch'], writes.epoch)
                if proof is not None:
                    return JSONResponse({'write_receipt': None, 'epoch_status': proof}, headers=HEADERS)
            raise HTTPException(error.status, str(error)) from None
        return JSONResponse(value, headers=HEADERS)

    # Install before workspace, folder and language shutdown handlers.
    router.add_event_handler('shutdown', writes.shutdown)
    return writes
