$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$editorArguments = @($args)
$projectRoot = $PSScriptRoot
$toolsRoot = Join-Path $projectRoot '.tools'
$runtimeRoot = Join-Path $toolsRoot 'editor-runtime'
$pythonVersion = '3.14.11'
$nodeVersion = '24.24.0'
$compilerVersion = '0.6.3'

function Confirm-Setup($description, $source, $destination) {
    Write-Host "`n$description"
    Write-Host "Source: $source"
    Write-Host "Editor files will be written to: $destination"
    Write-Host 'Existing installations and system settings are kept as they are.'
    return (Read-Host 'Continue? [y/N]') -match '^(y|yes|j|ja)$'
}

function Test-ManagedPath($path) {
    $fullPath = [IO.Path]::GetFullPath($path)
    $prefix = [IO.Path]::GetFullPath($runtimeRoot) + [IO.Path]::DirectorySeparatorChar
    if (!$fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Setup path is outside the editor runtime directory: $fullPath"
    }
    foreach ($folder in @($toolsRoot, $runtimeRoot)) {
        if ((Test-Path -LiteralPath $folder) -and
            ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Automatic setup needs a regular editor folder: $folder"
        }
    }
    return $fullPath
}

function New-SetupFolder($name) {
    $path = Test-ManagedPath (Join-Path $runtimeRoot "$name-$([guid]::NewGuid().ToString('N'))")
    [void] [IO.Directory]::CreateDirectory($path)
    return $path
}

function Remove-SetupFolder($path) {
    Remove-Item -LiteralPath (Test-ManagedPath $path) -Recurse -Force -ErrorAction SilentlyContinue
}

function Get-ArchiveSha256($path) {
    $stream = [IO.File]::OpenRead($path)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '')
    } finally {
        $algorithm.Dispose()
        $stream.Dispose()
    }
}

function Install-VerifiedZip($url, $sha256, $destination, $requiredFile, $nestedFolder = '') {
    $target = Test-ManagedPath $destination
    if (Test-Path -LiteralPath $target) {
        throw "The setup target already exists: $target. Move it aside if it is incomplete."
    }
    $stage = New-SetupFolder 'download'
    try {
        $zip = Join-Path $stage 'package.zip'
        $contents = Join-Path $stage 'files'
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip -TimeoutSec 120
        if ((Get-ArchiveSha256 $zip) -ne $sha256) {
            throw "The downloaded package did not match its SHA-256 checksum: $url"
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $contents)
        $source = if ($nestedFolder) { Join-Path $contents $nestedFolder } else { $contents }
        foreach ($file in $requiredFile) {
            if (!(Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) {
                throw "The package did not contain $file."
            }
        }
        [IO.Directory]::Move((Test-ManagedPath $source), $target)
    } finally {
        Remove-SetupFolder $stage
    }
}

function Get-SetupArchitecture {
    $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($machine) {
        'AMD64' { return 'x64' }
        'ARM64' { return 'arm64' }
        default { throw 'Automatic runtime setup is available on 64-bit x64 and ARM64 Windows.' }
    }
}

function Get-PythonCandidates {
    $ErrorActionPreference = 'Continue'
    Get-ChildItem -LiteralPath $runtimeRoot -Directory -Filter 'venv-*' -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'Scripts\python.exe' }
    Get-ChildItem -LiteralPath $runtimeRoot -Directory -Filter 'python-*' -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'tools\python.exe' }
    Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notmatch '\\Microsoft\\WindowsApps\\' } | ForEach-Object { $_.Source }
    $pyLauncher = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notmatch '\\Microsoft\\WindowsApps\\' }
    if ($pyLauncher) {
        & $pyLauncher.Source -0p 2>$null | ForEach-Object {
            if ($_ -match '((?:[A-Za-z]:\\|\\\\).+\\python\.exe)\s*$') { $Matches[1] }
        }
    }
}

function Test-NativeTool($exe, $arguments) {
    # Windows PowerShell can turn native stderr into an error during redirection.
    $ErrorActionPreference = 'Continue'
    & $exe @arguments *> $null
    return $? -and $LASTEXITCODE -eq 0
}

function Find-EditorPython($needsPillow) {
    $probe = if ($needsPillow) { 'import sys; assert sys.version_info[:2] >= (3, 10); from PIL import Image' }
             else { 'import sys; assert sys.version_info[:2] >= (3, 10)' }
    foreach ($candidate in (Get-PythonCandidates | Select-Object -Unique)) {
        if ((Test-Path -LiteralPath $candidate -PathType Leaf) -and
            (Test-NativeTool $candidate @('-E', '-B', '-c', $probe))) {
            return $candidate
        }
    }
}

function Install-EditorPython {
    $arch = Get-SetupArchitecture
    $package = if ($arch -eq 'arm64') { 'pythonarm64' } else { 'python' }
    $sha = if ($arch -eq 'arm64') { '489926EE800E40F04A1F1193C781747CC6D19E226A97C7AD41F1FD1D247676F4' }
           else { '8A4FA1EA5416120D30B6488AC4757CD0CCCA3F132E3B7DA22D696CCAD30090AE' }
    $url = "https://api.nuget.org/v3-flatcontainer/$package/$pythonVersion/$package.$pythonVersion.nupkg"
    $destination = Join-Path $runtimeRoot "python-$pythonVersion-$arch"
    if (!(Confirm-Setup "Python 3.10 or later was not found. Download portable Python ${pythonVersion}?" $url $destination)) { return }
    Install-VerifiedZip $url $sha $destination 'tools\python.exe'
    return (Join-Path $destination 'tools\python.exe')
}

function Install-EditorPillow($python) {
    $version = & $python -E -B -c "import sys; print('12.3.0' if sys.version_info[:2] == (3, 10) else '13.0.0')"
    if ($LASTEXITCODE -ne 0) { throw 'Could not identify the Python version for Pillow.' }
    if (!(Confirm-Setup "Pillow is missing in $python. Create a private environment with Pillow ${version}?" 'https://pypi.org/project/Pillow/' "$runtimeRoot\venv-*")) { return }
    $venv = New-SetupFolder 'venv'
    try {
        & $python -E -B -m venv $venv | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Could not create an isolated environment with $python." }
        $exe = Join-Path $venv 'Scripts\python.exe'
        $previousConfig = [Environment]::GetEnvironmentVariable('PIP_CONFIG_FILE', 'Process')
        try {
            [Environment]::SetEnvironmentVariable('PIP_CONFIG_FILE', 'nul', 'Process')
            & $exe -I -m pip --isolated --require-virtualenv --disable-pip-version-check --no-cache-dir install --index-url https://pypi.org/simple --only-binary=:all: --no-deps "Pillow==$version" | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'Pillow installation failed in the private environment.' }
        } finally {
            [Environment]::SetEnvironmentVariable('PIP_CONFIG_FILE', $previousConfig, 'Process')
        }
        & $exe -E -c 'from PIL import Image' | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Pillow could not be loaded from the private environment.' }
        return $exe
    } catch {
        Remove-SetupFolder $venv
        throw
    }
}

function Get-EditorNode {
    $paths = @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    $paths += @(Get-ChildItem -LiteralPath $runtimeRoot -Directory -Filter 'node-*' -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'node.exe' })
    foreach ($exe in ($paths | Select-Object -Unique)) {
        $npm = Join-Path (Split-Path -Parent $exe) 'node_modules\npm\bin\npm-cli.js'
        if ((Test-Path -LiteralPath $exe -PathType Leaf) -and (Test-Path -LiteralPath $npm -PathType Leaf) -and
            (Test-NativeTool $exe @('--version'))) {
            return @{ exe = $exe; npm = $npm }
        }
    }
}

function Install-EditorNode {
    $arch = Get-SetupArchitecture
    $sha = if ($arch -eq 'arm64') { 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f' }
           else { '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' }
    $folder = "node-v$nodeVersion-win-$arch"
    $url = "https://nodejs.org/dist/v$nodeVersion/$folder.zip"
    $destination = Join-Path $runtimeRoot "node-$nodeVersion-$arch"
    if (!(Confirm-Setup "Node.js with npm was not found. Download portable Node.js ${nodeVersion}?" $url $destination)) { return }
    Install-VerifiedZip $url $sha $destination @('node.exe', 'node_modules\npm\bin\npm-cli.js') $folder
    return @{ exe = (Join-Path $destination 'node.exe'); npm = (Join-Path $destination 'node_modules\npm\bin\npm-cli.js') }
}

function Test-Three($directory, $version) {
    if (!(Test-Path -LiteralPath (Join-Path $directory 'build\three.module.js') -PathType Leaf)) { return $false }
    try {
        return (Get-Content -Raw -LiteralPath (Join-Path $directory 'package.json') | ConvertFrom-Json).version -eq $version
    } catch {
        return $false
    }
}

function Install-Three($node, $version, $destination) {
    $target = Test-ManagedPath $destination
    if (Test-Path -LiteralPath $target) { throw "The Three.js setup target already exists: $target. Move it aside if it is incomplete." }
    $stage = New-SetupFolder 'three-setup'
    try {
        foreach ($file in @('package.json', 'package-lock.json')) {
            Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination $stage
        }
        $userConfig = Join-Path $stage 'user.npmrc'
        $globalConfig = Join-Path $stage 'global.npmrc'
        [IO.File]::WriteAllText($userConfig, '')
        [IO.File]::WriteAllText($globalConfig, '')
        Push-Location -LiteralPath $stage
        try {
            & $node.exe $node.npm ci --global=false --ignore-scripts --no-audit --no-fund --no-update-notifier --registry 'https://registry.npmjs.org/' --cache (Join-Path $stage 'cache') --userconfig $userConfig --globalconfig $globalConfig
            if ($LASTEXITCODE -ne 0) { throw 'Three.js installation failed in the private staging directory.' }
        } finally {
            Pop-Location
        }
        $source = Join-Path $stage 'node_modules\three'
        if (!(Test-Three $source $version)) { throw 'npm did not install the expected Three.js version.' }
        [IO.Directory]::Move((Test-ManagedPath $source), $target)
    } finally {
        Remove-SetupFolder $stage
    }
}

function Test-Compiler($directory) {
    return (Test-Path -LiteralPath (Join-Path $directory 'pymapconv.exe') -PathType Leaf) -and
           (Test-Path -LiteralPath (Join-Path $directory 'nvdxt.exe') -PathType Leaf)
}

try {
    $python = Find-EditorPython $true
    if ($editorArguments -contains '--stop') {
        if (!$python) { throw 'No editor Python is available. Close the editor command window to stop the server.' }
        & $python -E -B (Join-Path $projectRoot 'serve_editor.py') @editorArguments
        exit $LASTEXITCODE
    }

    if (!$python) {
        $base = Find-EditorPython $false
        if (!$base) { $base = Install-EditorPython }
        if ($base) { $python = Install-EditorPillow $base }
        if (!$python) { Write-Host 'Startup cancelled. Python with Pillow is required.'; exit 0 }
    }
    Write-Host "Using Python with Pillow: $python"

    $readThreeVersion = "import json, sys; print(json.load(open(sys.argv[1], encoding='utf-8'))['packages']['node_modules/three']['version'])"
    $threeVersion = & $python -E -B -c $readThreeVersion (Join-Path $projectRoot 'package-lock.json')
    if ($LASTEXITCODE -ne 0 -or $threeVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Three.js version in package-lock.json.' }
    $threeTarget = Join-Path $runtimeRoot "three-$threeVersion"
    if (!(Test-Three (Join-Path $projectRoot 'node_modules\three') $threeVersion) -and !(Test-Three $threeTarget $threeVersion)) {
        $node = Get-EditorNode
        if (!$node) { $node = Install-EditorNode }
        if (!$node) { Write-Host 'Startup cancelled. Node.js with npm is needed to set up Three.js.'; exit 0 }
        if (!(Confirm-Setup "Download Three.js $threeVersion from the lockfile using $($node.exe)?" 'https://registry.npmjs.org/' $threeTarget)) {
            Write-Host 'Startup cancelled. Three.js is required for the browser editor.'
            exit 0
        }
        Install-Three $node $threeVersion $threeTarget
    }

    if (!($editorArguments -match '^--compiler(?:=|$)')) {
        $compilerTarget = Join-Path $runtimeRoot "pymapconv-v$compilerVersion"
        if (!(Test-Compiler (Join-Path $toolsRoot "pymapconv-v$compilerVersion")) -and !(Test-Compiler $compilerTarget)) {
            $url = "https://github.com/Beherith/springrts_smf_compiler/releases/download/v$compilerVersion/pymapconv.v$compilerVersion.windows-amd64.zip"
            if (Confirm-Setup "Download PyMapConv v$compilerVersion and its texture compiler? These are needed for map compilation." $url $compilerTarget) {
                Install-VerifiedZip $url '576689AEAA71D33367194CA503C8575F2C553CC73AEEBFB91A5BF10BC73B6F26' $compilerTarget @('pymapconv.exe', 'nvdxt.exe')
            } else {
                Write-Host 'Starting without PyMapConv. Operations that compile maps will be unavailable.'
            }
        }
    }

    & $python -E -B (Join-Path $projectRoot 'serve_editor.py') --reuse --launcher-window @editorArguments
    exit $LASTEXITCODE
} catch {
    Write-Host "Editor startup: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
