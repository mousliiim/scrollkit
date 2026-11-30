[CmdletBinding()]
param(
    [string] $InstallRoot = (Join-Path $env:LOCALAPPDATA 'ScrollKit'),
    [switch] $NoOpen,
    # Do not add the "ScrollKit Remote" shortcut to the Start menu.
    [switch] $NoShortcut,
    [ValidateSet('auto', 'en', 'fr')][string] $Language = 'auto'
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
# This script lives in setup/ inside the extracted ScrollKit folder.
$scriptFolder = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$base = Split-Path -Parent $scriptFolder
$useFrench = $Language -eq 'fr' -or ($Language -eq 'auto' -and (Get-UICulture).TwoLetterISOLanguageName -eq 'fr')
function Localize([string] $English, [string] $French) {
    if ($useFrench) { return $French }
    return $English
}

function Test-ScrollKitFolder([string] $Folder) {
    $manifestPath = Join-Path $Folder 'manifest.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { return $false }
    try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        return ($manifest.name -eq 'ScrollKit' -and $manifest.manifest_version -eq 3)
    } catch {
        return $false
    }
}

# Extension entries of the build (tools/verify-artifacts.mjs checks this list against the build output).
# An explicit list keeps stray files (for example __MACOSX from some unzip tools) out of the extension folder.
$entries = @('manifest.json', 'background.js', 'popup.html', 'content-scripts', 'chunks', 'assets', 'icons', '_locales', 'LICENSE', 'COPYRIGHT', 'THIRD_PARTY_LICENSES.txt')
$required = @('manifest.json', 'background.js', 'popup.html', 'content-scripts', 'icons', '_locales')
# Older portable ZIPs put the extension in a subfolder.
$source = @($base, (Join-Path $base 'extension')) | Where-Object {
    $candidate = $_
    (Test-ScrollKitFolder $candidate) -and @($required | Where-Object {
        -not (Test-Path -LiteralPath (Join-Path $candidate $_))
    }).Count -eq 0
} | Select-Object -First 1

if (-not $source) {
    throw (Localize 'Extract all of ScrollKit.zip before running this script.' 'Extrais completement ScrollKit.zip avant de lancer ce script.')
}
$files = @($entries | Where-Object { Test-Path -LiteralPath (Join-Path $source $_) })

$root = [System.IO.Path]::GetFullPath($InstallRoot)
$target = Join-Path $root 'extension'
if ([System.IO.Path]::GetFullPath($source) -ne $target) {
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    $token = [guid]::NewGuid().ToString('N')
    $stage = Join-Path $root ("stage-$token")
    $backup = Join-Path $root ("backup-$token")

    if ((Test-Path -LiteralPath $target) -and -not (Test-ScrollKitFolder $target)) {
        throw (Localize "Another folder already exists here: $target" "Un autre dossier existe deja ici : $target")
    }

    New-Item -ItemType Directory -Path $stage | Out-Null
    try {
        foreach ($file in $files) {
            Copy-Item -LiteralPath (Join-Path $source $file) -Destination $stage -Recurse
        }
        if (-not (Test-ScrollKitFolder $stage)) { throw (Localize 'The copied manifest is invalid.' 'Le manifeste copie est invalide.') }
        if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination $backup }
        try {
            Move-Item -LiteralPath $stage -Destination $target
        } catch {
            if (Test-Path -LiteralPath $backup) { Move-Item -LiteralPath $backup -Destination $target }
            throw
        }
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
    } finally {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    }
}

# Phone remote: the relay and its double-click launcher, next to the extension; the setup guide in setup/.
$relaySource = Join-Path $base 'remote'
$launcherSource = Join-Path $base 'Start ScrollKit Remote (Windows).cmd'
$launcherName = 'Start ScrollKit Remote.cmd'
$launcher = $null
if ((Test-Path -LiteralPath (Join-Path $relaySource 'server.mjs')) -and (Test-Path -LiteralPath $launcherSource)) {
    $relayTarget = Join-Path $root 'remote'
    if ([System.IO.Path]::GetFullPath($relaySource) -ne $relayTarget) {
        if ((Test-Path -LiteralPath $relayTarget) -and -not (Test-Path -LiteralPath (Join-Path $relayTarget 'server.mjs'))) {
            throw (Localize "Another folder already exists here: $relayTarget" "Un autre dossier existe deja ici : $relayTarget")
        }
        if (Test-Path -LiteralPath $relayTarget) { Remove-Item -LiteralPath $relayTarget -Recurse -Force }
        Copy-Item -LiteralPath $relaySource -Destination $relayTarget -Recurse
    }
    $launcher = Join-Path $root $launcherName
    Copy-Item -LiteralPath $launcherSource -Destination $launcher -Force
    if (-not $NoShortcut) {
        # scrollkit://start-remote lets the extension popup start the remote (per user, no administrator rights).
        try {
            $script = Join-Path $relayTarget 'start-remote.ps1'
            $command = '"' + (Join-Path $PSHOME 'powershell.exe') + '" -NoProfile -ExecutionPolicy Bypass -File "' + $script + '" -Folder "' + $root + '" -Pause'
            $key = 'HKCU:\Software\Classes\scrollkit'
            New-Item -Path "$key\shell\open\command" -Force | Out-Null
            Set-Item -Path $key -Value 'URL:ScrollKit Remote'
            New-ItemProperty -Path $key -Name 'URL Protocol' -Value '' -Force | Out-Null
            Set-Item -Path "$key\shell\open\command" -Value $command
        } catch {
            Write-Warning (Localize 'The quick-start link for the remote could not be registered.' 'Le lancement rapide de la telecommande n''a pas pu etre enregistre.')
        }
        try {
            $programs = [Environment]::GetFolderPath('Programs')
            $shell = New-Object -ComObject WScript.Shell
            $shortcut = $shell.CreateShortcut((Join-Path $programs 'ScrollKit Remote.lnk'))
            $shortcut.TargetPath = $launcher
            $shortcut.WorkingDirectory = $root
            $shortcut.Description = 'Start the ScrollKit phone remote'
            $shortcut.Save()
        } catch {
            Write-Warning (Localize 'The Start menu shortcut could not be created.' 'Le raccourci du menu Demarrer n''a pas pu etre cree.')
        }
    }
}

$guideTarget = Join-Path $root 'setup'
if ([System.IO.Path]::GetFullPath($scriptFolder) -ne $guideTarget) {
    New-Item -ItemType Directory -Path $guideTarget -Force | Out-Null
    foreach ($file in @('welcome.html', 'welcome.css', 'welcome.js', 'tokens.css', 'scrollkit-logo.svg', 'favicon.svg', 'images')) {
        $from = Join-Path $scriptFolder $file
        if (Test-Path -LiteralPath $from) { Copy-Item -LiteralPath $from -Destination $guideTarget -Recurse -Force }
    }
}
$guide = Join-Path $guideTarget 'welcome.html'

Write-Host ''
Write-Host (Localize "ScrollKit is installed in $root" "ScrollKit est installé dans $root")
Write-Host ''
Write-Host (Localize 'Last step, in Chrome (a guide opens now):' 'Dernière étape, dans Chrome (un guide s''ouvre maintenant) :')
Write-Host (Localize '  1. Type chrome://extensions in the address bar and press Enter.' '  1. Tape chrome://extensions dans la barre d''adresse puis Entrée.')
Write-Host (Localize '  2. Turn on "Developer mode" (top right).' '  2. Active le « Mode développeur » (en haut à droite).')
Write-Host (Localize '  3. Click "Load unpacked" and choose this folder (its path is already copied):' '  3. Clique sur « Charger l''extension non empaquetée » et choisis ce dossier (son chemin est déjà copié) :')
Write-Host "     $target"
if ($launcher) {
    Write-Host ''
    if (-not $NoShortcut) {
        Write-Host (Localize "Phone remote: open 'ScrollKit Remote' from the Start menu." "Télécommande : ouvre « ScrollKit Remote » dans le menu Démarrer.")
    } else {
        Write-Host (Localize "Phone remote: double-click $launcher" "Télécommande : double-clique sur $launcher")
    }
}

if (-not $NoOpen) {
    if (Get-Command Set-Clipboard -ErrorAction SilentlyContinue) {
        try { Set-Clipboard -Value $target } catch { }
    }
    # Chrome refuses to open chrome:// pages from another program: open the setup guide instead.
    $language = if ($useFrench) { 'fr' } else { 'en' }
    $url = ([Uri] $guide).AbsoluteUri + '#lang=' + $language + '&path=' + [Uri]::EscapeDataString($target)
    $chrome = @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ } |
        ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if ($chrome) { Start-Process -FilePath $chrome -ArgumentList $url } elseif (Test-Path -LiteralPath $guide) { Start-Process $url }
}
