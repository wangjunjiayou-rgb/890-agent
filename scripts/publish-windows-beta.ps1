[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Version,
    [switch]$Publish,
    [switch]$ShanghaiMirror
)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\z') {
    throw 'Expected a semantic version.'
}
$directoryPath = (Resolve-Path -LiteralPath $Directory).Path
$notesFile = Join-Path $directoryPath 'release-notes.md'
if (Test-Path -LiteralPath $notesFile -PathType Leaf) {
    & node (Join-Path $PSScriptRoot 'prepare-domestic-release-notes.ts') $directoryPath $Version
    if ($LASTEXITCODE -ne 0) { throw 'Failed to prepare release notes.' }
}
$verifier = Join-Path $PSScriptRoot 'verify-desktop-update-feed.ts'
& node $verifier $directoryPath --expected-version $Version
if ($LASTEXITCODE -ne 0) { throw 'Local Windows feed verification failed.' }
$installer = "890-Agent-$Version-x64.exe"
$assets = foreach ($name in $installer, "$installer.blockmap", 'latest.yml') {
    $item = Get-Item -LiteralPath (Join-Path $directoryPath $name)
    [pscustomobject]@{ Name = $name; File = $item.FullName; Size = $item.Length; SHA = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA512).Hash.ToLowerInvariant() }
}
$manifest = Get-Content -Raw -LiteralPath $assets[2].File
$exeEntries = [regex]::Matches($manifest, "(?m)^  - url: '?([^'`r`n]+\.exe)'?[ `t]*`r?$")
if ($exeEntries.Count -ne 1 -or $exeEntries[0].Groups[1].Value -cne $installer) {
    throw 'The Windows x64 beta channel must contain exactly one installer.'
}
if (-not $Publish) { Write-Output 'Candidate verified. Add -Publish to update the website.'; return }

$publishHost = $env:AGENT890_PUBLISH_HOST
if (-not $publishHost) { throw 'Set AGENT890_PUBLISH_HOST for your deployment.' }
$rootUrl = 'https://890agent.com/updates/desktop/beta/windows-x64/'
$shanghaiUrl = $env:AGENT890_MIRROR_URL
if ($ShanghaiMirror -and -not $shanghaiUrl) { throw 'Set AGENT890_MIRROR_URL for your mirror.' }
$stage = "/home/ubuntu/.cache/890agent-publish/beta-windows-x64/$Version"
$identity = $env:AGENT890_DEPLOY_IDENTITY
if (-not $identity) { throw 'Set AGENT890_DEPLOY_IDENTITY to a local SSH identity file.' }
$sshOptions = @('-i', $identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=25')

function Invoke-FeedSsh([string]$Command) {
    $result = & ssh.exe @sshOptions $publishHost $Command
    if ($LASTEXITCODE -ne 0) { throw "SSH failed (exit $LASTEXITCODE). Rerun the same command to resume." }
    return $result
}
function Send-FeedFile([string]$Local, [string]$RemoteName, [string]$Hash) {
    $remote = "$stage/$RemoteName"
    if ((Invoke-FeedSsh "if test -f '$remote' && printf '%s  %s\n' '$Hash' '$remote' | sha512sum --check --status; then echo ready; fi") -eq 'ready') {
        Write-Output "Reusing staged $RemoteName"; return
    }
    $partial = "$remote.$([guid]::NewGuid().ToString('N')).part"
    try {
        & scp.exe @sshOptions -q $Local "${publishHost}:$partial"
        if ($LASTEXITCODE -ne 0) { throw "Upload failed for $RemoteName." }
        Invoke-FeedSsh "printf '%s  %s\n' '$Hash' '$partial' | sha512sum --check --status && chmod 600 '$partial' && mv -f -- '$partial' '$remote'"
    } finally {
        if ($LASTEXITCODE -ne 0) {
            & ssh.exe @sshOptions $publishHost "rm -f -- '$partial'" | Out-Null
        }
    }
}
function Read-PublicAsset($Asset, [string]$Name, [string]$Base = $rootUrl) {
    $assetUrl = $Base + [Uri]::EscapeDataString($Name)
    if ($Base -eq $rootUrl -and $Name -ne 'latest.yml') {
        $next = & curl.exe --noproxy '*' --silent --show-error --fail --head --output NUL --write-out '%{redirect_url}' --connect-timeout 15 --max-time 45 $assetUrl
        if ($LASTEXITCODE -ne 0) { throw "Public HEAD failed for $Name." }
        if ($next) {
            if ($next -cne ($shanghaiUrl + $Asset.Name)) { throw "Unexpected redirect for $Name." }
            $assetUrl = $next
        } elseif ($ShanghaiMirror) { throw "Expected Shanghai redirect for $Name." }
    }
    if ($Asset.Size -ge 16MB) {
        & (Join-Path $PSScriptRoot 'verify-public-update-asset.ps1') -Url $assetUrl -LocalFile $Asset.File
        return
    }
    $download = Join-Path $scratch "readback-$Name"
    & curl.exe --noproxy '*' --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 1800 --retry 2 --header 'Cache-Control: no-cache' --output $download $assetUrl
    if ($LASTEXITCODE -ne 0) { throw "Public GET failed for $Name." }
    if ((Get-Item -LiteralPath $download).Length -ne $Asset.Size -or (Get-FileHash -LiteralPath $download -Algorithm SHA512).Hash -ne $Asset.SHA) {
        throw "Public bytes do not match the local candidate: $Name"
    }
    Remove-Item -LiteralPath $download
    Write-Output "Public SHA-512 verified: $Name"
}

$scratch = [IO.Path]::Combine([IO.Path]::GetTempPath(), '890-feed-readback-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $scratch
try {
    Invoke-FeedSsh "umask 077 && mkdir -p -- '$stage' && chmod 700 '$stage'"
    $helper = Join-Path $PSScriptRoot 'lib\publish_windows_beta.py'
    $helperHash = (Get-FileHash -LiteralPath $helper -Algorithm SHA512).Hash.ToLowerInvariant()
    $helperName = "publish-$helperHash.py"
    Send-FeedFile $helper $helperName $helperHash
    foreach ($asset in $assets) { Send-FeedFile $asset.File $asset.Name $asset.SHA }
    $hashes = $assets.SHA -join ' '
    $transaction = "sudo -n python3 -I '$stage/$helperName'"
    Invoke-FeedSsh "$transaction stage '$Version' $hashes"
    if ($ShanghaiMirror) {
        Read-PublicAsset $assets[0] $installer $shanghaiUrl
        Read-PublicAsset $assets[1] "$installer.blockmap" $shanghaiUrl
        Invoke-FeedSsh "$transaction mirror '$Version' $hashes"
    }
    Read-PublicAsset $assets[0] $installer
    Read-PublicAsset $assets[1] "$installer.blockmap"
    $headersFile = Join-Path $scratch 'range-headers'
    $rangeFile = Join-Path $scratch 'range-bytes'
    & curl.exe --noproxy '*' --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --range 0-1 --max-filesize 2 --max-time 45 --dump-header $headersFile --output $rangeFile ($rootUrl + [Uri]::EscapeDataString($installer))
    if ($LASTEXITCODE -ne 0) { throw 'Public byte-range GET failed.' }
    $header = Get-Content -LiteralPath $headersFile -Raw
    $bytes = [IO.File]::ReadAllBytes($rangeFile)
    if ($header -notmatch "(?im)^content-range:\s*bytes 0-1/$($assets[0].Size)\s*$" -or $bytes.Length -ne 2 -or $bytes[0] -ne 0x4d -or $bytes[1] -ne 0x5a) {
        throw 'Public server returned the wrong installer byte range.'
    }
    Invoke-FeedSsh "$transaction activate '$Version' $hashes"
    Read-PublicAsset $assets[2] 'latest.yml'
    Read-PublicAsset $assets[0] 'download.exe'
    Write-Output "Published and verified: ${rootUrl}download.exe ($Version)"
    Invoke-FeedSsh "rm -f -- '$stage/$installer' '$stage/$installer.blockmap' '$stage/latest.yml' '$stage/$helperName'; rmdir '$stage' 2>/dev/null || true"
} finally {
    $parentPath = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
    $resolved = (Resolve-Path -LiteralPath $scratch).Path
    if ([IO.Path]::GetDirectoryName($resolved) -eq $parentPath -and [IO.Path]::GetFileName($resolved) -match '^890-feed-readback-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
