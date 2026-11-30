# Starts the ScrollKit relay (phone remote and external screens) on Windows, for people who never used a terminal.
# 1. Uses Node.js 22+ when it is installed, or the copy this script installed before.
# 2. Otherwise downloads the current Node.js LTS from nodejs.org into the user's folder (no administrator rights),
#    after checking its SHA-256 against the official SHASUMS256.txt.
# 3. Starts `server.mjs --lan` from this folder. Keep the window open while you use the remote.
[CmdletBinding(PositionalBinding = $false)]
param(
    [string] $NodeRoot = (Join-Path $env:LOCALAPPDATA 'ScrollKit\node'),
    # Folder that holds the 'Start ScrollKit Remote' launcher (shown by the popup, used by the scrollkit:// link).
    [string] $Folder = '',
    # Wait for Enter before closing when the relay stops with an error (started from the popup).
    [switch] $Pause,
    # Do not register the scrollkit:// link and the Start menu shortcut (checks and tests).
    [switch] $NoRegister,
    [ValidateSet('auto', 'en', 'fr')][string] $Language = 'auto',
    # Download without asking.
    [switch] $Yes,
    # Prepare Node.js and exit without starting the relay (checks and tests).
    [switch] $NoStart,
    # Anything else (for example the scrollkit:// address Windows passes) is ignored.
    [Parameter(ValueFromRemainingArguments = $true)] $Ignored
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$scriptFolder = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $Folder) { $Folder = Split-Path -Parent $scriptFolder }
$Folder = $Folder.TrimEnd('\').TrimEnd('.').TrimEnd('\')
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$useFrench = $Language -eq 'fr' -or ($Language -eq 'auto' -and (Get-UICulture).TwoLetterISOLanguageName -eq 'fr')
function Localize([string] $English, [string] $French) { if ($useFrench) { $French } else { $English } }
$minimumMajor = 22

function Get-NodeMajor([string] $Executable) {
    if (-not $Executable -or -not (Test-Path -LiteralPath $Executable -PathType Leaf)) { return 0 }
    try {
        $version = (& $Executable --version 2>$null | Select-Object -First 1)
        if ($version -match '^v(\d+)\.') { return [int] $Matches[1] }
    } catch { }
    return 0
}

function Find-Node {
    # Node.js already on this computer first (installer, nvm-windows, Volta, Scoop, Chocolatey), then our copy.
    # Copies bundled inside other apps (WindowsApps) are not reused.
    $candidates = @(Get-Command node.exe -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source } |
        Where-Object { $_ -notmatch '\\WindowsApps\\' })
    $candidates += @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        $(if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe' }),
        (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'),
        $(if ($env:NVM_SYMLINK) { Join-Path $env:NVM_SYMLINK 'node.exe' }),
        (Join-Path $env:LOCALAPPDATA 'Volta\bin\node.exe'),
        (Join-Path $env:ProgramFiles 'Volta\node.exe'),
        (Join-Path $env:USERPROFILE 'scoop\apps\nodejs-lts\current\node.exe'),
        (Join-Path $env:USERPROFILE 'scoop\apps\nodejs\current\node.exe'),
        (Join-Path $NodeRoot 'node.exe')
    ) | Where-Object { $_ }
    foreach ($candidate in $candidates) {
        if ((Get-NodeMajor $candidate) -ge $minimumMajor) { return $candidate }
    }
    return $null
}

function Install-Node {
    $arch = switch ($env:PROCESSOR_ARCHITECTURE) {
        'AMD64' { 'x64' }
        'ARM64' { 'arm64' }
        default { throw (Localize 'This computer is not supported by current Node.js releases (64-bit Windows is required).' 'Cet ordinateur n''est pas pris en charge par Node.js (Windows 64 bits requis).') }
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $index = Invoke-RestMethod -UseBasicParsing -Uri 'https://nodejs.org/dist/index.json'
    $release = $index | Where-Object {
        $_.lts -and $_.version -match '^v(\d+)\.' -and [int] $Matches[1] -ge $minimumMajor -and $_.files -contains "win-$arch-zip"
    } | Select-Object -First 1
    if (-not $release) { throw (Localize 'No Node.js release found for this computer.' 'Aucune version de Node.js trouvée pour cet ordinateur.') }
    $version = $release.version
    $name = "node-$version-win-$arch"
    $base = "https://nodejs.org/dist/$version"
    $temporary = Join-Path ([IO.Path]::GetTempPath()) ("scrollkit-node-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $temporary | Out-Null
    try {
        Write-Host (Localize "Downloading Node.js $version (about 30 MB)..." "Téléchargement de Node.js $version (environ 30 Mo)...")
        $archive = Join-Path $temporary "$name.zip"
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$name.zip" -OutFile $archive
        $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
        $expected = ($sums -split "`n" | Where-Object { $_ -match "^([0-9a-f]{64})\s+$([regex]::Escape("$name.zip"))\s*$" } | Select-Object -First 1)
        if (-not $expected) { throw 'Missing checksum.' }
        $expected = ($expected -split '\s+')[0]
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
        if ($actual -ne $expected) { throw (Localize 'The download is damaged (checksum mismatch). Try again.' 'Le téléchargement est endommagé (empreinte différente). Réessaie.') }
        Expand-Archive -LiteralPath $archive -DestinationPath $temporary
        $parent = Split-Path -Parent $NodeRoot
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
        if (Test-Path -LiteralPath $NodeRoot) { Remove-Item -LiteralPath $NodeRoot -Recurse -Force }
        Move-Item -LiteralPath (Join-Path $temporary $name) -Destination $NodeRoot
    } finally {
        Remove-Item -LiteralPath $temporary -Recurse -Force -ErrorAction SilentlyContinue
    }
    return (Join-Path $NodeRoot 'node.exe')
}

Write-Host 'ScrollKit'
$node = Find-Node
if (-not $node) {
    Write-Host ''
    Write-Host (Localize 'The phone remote needs Node.js, a free program from nodejs.org (about 30 MB).' 'La télécommande a besoin de Node.js, un programme gratuit de nodejs.org (environ 30 Mo).')
    Write-Host (Localize "ScrollKit can download it for you into $NodeRoot (no administrator rights needed)." "ScrollKit peut le télécharger pour toi dans $NodeRoot (sans droits administrateur).")
    if (-not $Yes) {
        $answer = Read-Host (Localize 'Download it now? [Y/n]' 'Le télécharger maintenant ? [O/n]')
        if ($answer -and $answer -notmatch '^(y|yes|o|oui)$') {
            Write-Host (Localize 'Nothing was downloaded. You can also install Node.js yourself from https://nodejs.org.' 'Rien n''a été téléchargé. Tu peux aussi installer Node.js toi-même depuis https://nodejs.org.')
            exit 1
        }
    }
    $node = Install-Node
    if ((Get-NodeMajor $node) -lt $minimumMajor) { throw (Localize 'Node.js could not be prepared.' 'Node.js n''a pas pu être préparé.') }
}
Write-Host (Localize "Node.js: $node" "Node.js : $node")

# Next time, the popup's "Start the remote" button (scrollkit://start-remote) and the Start menu start this
# launcher directly. Per-user registration, no administrator rights; the address itself is never used.
$launcherScript = Join-Path $scriptFolder 'start-remote.ps1'
if (-not $NoRegister) {
    try {
        $command = '"' + (Join-Path $PSHOME 'powershell.exe') + '" -NoProfile -ExecutionPolicy Bypass -File "' + $launcherScript + '" -Folder "' + $Folder + '" -Pause'
        $key = 'HKCU:\Software\Classes\scrollkit'
        New-Item -Path "$key\shell\open\command" -Force | Out-Null
        Set-Item -Path $key -Value 'URL:ScrollKit Remote'
        New-ItemProperty -Path $key -Name 'URL Protocol' -Value '' -Force | Out-Null
        Set-Item -Path "$key\shell\open\command" -Value $command
        $launcherFile = @('Start ScrollKit Remote.cmd', 'Start ScrollKit Remote (Windows).cmd') |
            ForEach-Object { Join-Path $Folder $_ } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        $shortcutPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'ScrollKit Remote.lnk'
        if ($launcherFile) {
            $shell = New-Object -ComObject WScript.Shell
            $shortcut = $shell.CreateShortcut($shortcutPath)
            $shortcut.TargetPath = $launcherFile
            $shortcut.WorkingDirectory = $Folder
            $shortcut.Description = 'Start the ScrollKit phone remote'
            $shortcut.Save()
        }
    } catch {
        Write-Warning (Localize 'The quick-start link could not be registered; double-click this launcher next time.' 'Le lancement rapide n''a pas pu être enregistré ; double-clique sur ce lanceur la prochaine fois.')
    }
}
if ($NoStart) { exit 0 }

$server = Join-Path $scriptFolder 'server.mjs'
Write-Host ''
Write-Host (Localize 'Starting the ScrollKit relay. Keep this window open while you use the remote.' 'Démarrage du relais ScrollKit. Garde cette fenêtre ouverte pendant que tu utilises la télécommande.')
Write-Host (Localize 'If Windows asks to allow network access, accept it so your phone can connect.' 'Si Windows demande d''autoriser l''accès au réseau, accepte pour que ton téléphone puisse se connecter.')
Write-Host ''
$languageArgument = if ($useFrench) { @('--lang', 'fr') } else { @('--lang', 'en') }
$env:SCROLLKIT_LAUNCHER = '1'
$env:SCROLLKIT_FOLDER = $Folder
& $node $server --lan @languageArgument
$code = $LASTEXITCODE
if ($Pause -and $code -ne 0) { Read-Host (Localize 'Press Enter to close' 'Appuie sur Entrée pour fermer') | Out-Null }
exit $code
