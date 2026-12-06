[CmdletBinding()]
param(
    [Parameter(Mandatory)][uri]$Url,
    [Parameter(Mandatory)][string]$LocalFile,
    [ValidateRange(1, 16)][int]$Parallel = 10,
    [ValidateRange(1, 16)][int]$ChunkMiB = 2
)
$ErrorActionPreference = 'Stop'
if ($Url.UserInfo -or ($Url.Scheme -ne 'https' -and -not ($Url.Scheme -eq 'http' -and $Url.IsLoopback))) {
    throw 'Use a public HTTPS asset URL or a loopback test fixture.'
}
$file = Get-Item -LiteralPath $LocalFile
if ($file.Length -le 0) { throw 'Expected a nonempty reference file.' }
$localHash = [Security.Cryptography.SHA512]::Create()
$stream = $file.OpenRead()
try { $expected = [BitConverter]::ToString($localHash.ComputeHash($stream)).Replace('-', '') }
finally { $stream.Dispose(); $localHash.Dispose() }
$chunkSize = $ChunkMiB * 1MB
Add-Type -AssemblyName System.Net.Http
$handler = [Net.Http.HttpClientHandler]::new()
$handler.UseProxy = $false
$handler.AllowAutoRedirect = $false
$handler.MaxConnectionsPerServer = $Parallel
$client = [Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromSeconds(180)
$client.MaxResponseContentBufferSize = $chunkSize
$client.DefaultRequestHeaders.TryAddWithoutValidation('Cache-Control', 'no-cache') | Out-Null
$client.DefaultRequestHeaders.TryAddWithoutValidation('Accept-Encoding', 'identity') | Out-Null
$pending = [Collections.Generic.Queue[object]]::new()
$digest = [Security.Cryptography.SHA512]::Create()

function Start-Range([long]$First, [long]$Last) {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, $Url)
    $request.Headers.Range = [Net.Http.Headers.RangeHeaderValue]::new($First, $Last)
    return [pscustomobject]@{ First = $First; Last = $Last; Request = $request; Task = $client.SendAsync($request) }
}

try {
    [long]$next = 0
    $parts = 0
    $retries = 0
    while ($next -lt $file.Length -or $pending.Count -gt 0) {
        # Requests run concurrently. Consume their buffers in ascending offset order.
        while ($next -lt $file.Length -and $pending.Count -lt $Parallel) {
            $end = [Math]::Min([long]($next + $chunkSize - 1), [long]($file.Length - 1))
            $pending.Enqueue((Start-Range $next $end))
            $next = $end + 1
        }
        $part = $pending.Dequeue()
        for ($attempt = 1; $attempt -le 4; $attempt++) {
            $response = $null
            try {
                $response = $part.Task.GetAwaiter().GetResult()
                $range = $response.Content.Headers.ContentRange
                if ([int]$response.StatusCode -ne 206 -or $null -eq $range -or $range.Unit -ne 'bytes' -or
                    $range.From -ne $part.First -or $range.To -ne $part.Last -or $range.Length -ne $file.Length) {
                    throw "Unexpected HTTP $([int]$response.StatusCode) or Content-Range '$range'."
                }
                $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
                if ($bytes.LongLength -ne $part.Last - $part.First + 1) { throw 'Range payload has the wrong length.' }
                $null = $digest.TransformBlock($bytes, 0, $bytes.Length, $bytes, 0)
                $parts++
                break
            } catch {
                if ($attempt -eq 4) { throw "Range $($part.First)-$($part.Last) failed: $_" }
                $retries++
            } finally {
                if ($null -ne $response) { $response.Dispose() }
                $part.Request.Dispose()
            }
            Start-Sleep -Seconds $attempt
            $part = Start-Range $part.First $part.Last
        }
    }
    $null = $digest.TransformFinalBlock([byte[]]::new(0), 0, 0)
    $actual = [BitConverter]::ToString($digest.Hash).Replace('-', '')
    if ($actual -ne $expected) { throw 'Public SHA-512 differs from the local candidate.' }
    Write-Output "Public SHA-512 verified: $($Url.AbsolutePath) ($($file.Length) bytes, $parts ranges, $retries retries)"
} finally {
    $client.Dispose()
    foreach ($part in $pending) { $part.Request.Dispose() }
    $digest.Dispose()
}
