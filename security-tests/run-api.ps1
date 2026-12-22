[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

function Stop-ApiLauncher([string]$Reason) {
    throw "Security test API launcher refused to start: $Reason"
}

$testConfig = & (Join-Path $PSScriptRoot "preflight.ps1") -PassThru
if (
    -not $testConfig -or
    $testConfig.Host -cne "127.0.0.1" -or
    $testConfig.Port -cne "27018" -or
    $testConfig.Database -cne "printnai_security_test" -or
    $testConfig.MongoUri -cne "mongodb://127.0.0.1:27018/printnai_security_test"
) {
    Stop-ApiLauncher "the dedicated test configuration did not pass validation"
}

foreach ($name in @(
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "JWT_SECRET",
    "NODE_OPTIONS",
    "NODE_PATH",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY"
)) {
    if (-not [string]::IsNullOrWhiteSpace(
        [Environment]::GetEnvironmentVariable($name)
    )) {
        Stop-ApiLauncher "inherited variable '$name' is set; clear it before continuing"
    }
}

$context = (& docker context show 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $context -cne "desktop-linux") {
    Stop-ApiLauncher "Docker context is not desktop-linux"
}

$dockerEndpoint = (
    & docker context inspect $context --format '{{.Endpoints.docker.Host}}' 2>$null |
        Out-String
).Trim()
if (
    $LASTEXITCODE -ne 0 -or
    $dockerEndpoint -cne "npipe:////./pipe/dockerDesktopLinuxEngine"
) {
    Stop-ApiLauncher "Docker endpoint is not the expected local Docker Desktop engine"
}

$dockerServerVersion = (
    & docker info --format "{{.ServerVersion}}" 2>$null | Out-String
).Trim()
if (
    $LASTEXITCODE -ne 0 -or
    [string]::IsNullOrWhiteSpace($dockerServerVersion)
) {
    Stop-ApiLauncher "the local Docker daemon is unavailable"
}

$containerJson = & docker inspect printnai-security-test-mongo-rs0 2>$null
if ($LASTEXITCODE -ne 0) {
    Stop-ApiLauncher "the dedicated MongoDB container is unavailable"
}
$container = ($containerJson -join "`n") | ConvertFrom-Json
if (
    $container.Name -cne "/printnai-security-test-mongo-rs0" -or
    -not $container.State.Running -or
    $container.Config.Image -cne "mongo:8.0" -or
    $container.Config.Labels.'com.docker.compose.project' -cne "printnai-security-tests-rs0" -or
    $container.Config.Labels.'com.docker.compose.service' -cne "mongodb"
) {
    Stop-ApiLauncher "the MongoDB container identity or running state is unexpected"
}

$publishedPorts = @(
    $container.NetworkSettings.Ports.PSObject.Properties |
        Where-Object { $null -ne $_.Value }
)
$mongoBindings = @($container.NetworkSettings.Ports.'27018/tcp')
if (
    $publishedPorts.Count -ne 1 -or
    $publishedPorts[0].Name -cne "27018/tcp" -or
    $mongoBindings.Count -ne 1 -or
    $mongoBindings[0].HostIp -cne "127.0.0.1" -or
    $mongoBindings[0].HostPort -cne "27018"
) {
    Stop-ApiLauncher "the test MongoDB port is not published exclusively at 127.0.0.1:27018"
}

$replicaResult = & docker exec printnai-security-test-mongo-rs0 `
    mongosh --quiet `
    "mongodb://127.0.0.1:27018/printnai_security_test" `
    --eval 'const h=db.adminCommand({hello:1});print(db.getName());print(h.setName||String.fromCharCode());'
$replicaLines = @($replicaResult | ForEach-Object { $_.Trim() })
if ($LASTEXITCODE -ne 0 -or $replicaLines.Count -ne 2 -or $replicaLines[0] -cne "printnai_security_test" -or $replicaLines[1] -cne "rs0") {
    Stop-ApiLauncher "the dedicated test database or rs0 replica-set identity could not be confirmed"
}

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$entryPoint = Join-Path $repositoryRoot "server\src\index.ts"
if (-not (Test-Path -LiteralPath $entryPoint -PathType Leaf)) {
    Stop-ApiLauncher "the backend entrypoint is missing"
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand -or -not (Test-Path -LiteralPath $nodeCommand.Source)) {
    Stop-ApiLauncher "the existing Node.js executable is unavailable"
}

$tsxCandidates = @(
    (Join-Path $repositoryRoot "node_modules\tsx\dist\cli.mjs"),
    (Join-Path $repositoryRoot "server\node_modules\tsx\dist\cli.mjs")
)
$tsxCli = $tsxCandidates |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1
if (-not $tsxCli) {
    Stop-ApiLauncher "the existing local tsx executable is unavailable"
}

$systemRoot = [Environment]::GetEnvironmentVariable("SystemRoot")
if ([string]::IsNullOrWhiteSpace($systemRoot)) {
    Stop-ApiLauncher "SystemRoot is unavailable"
}

$workingDirectory = Join-Path `
    ([IO.Path]::GetTempPath()) `
    ("printnai-security-api-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $workingDirectory | Out-Null

$jwtBytes = New-Object byte[] 48
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $random.GetBytes($jwtBytes)
}
finally {
    $random.Dispose()
}
$testJwtSecret = [Convert]::ToBase64String($jwtBytes)
[Array]::Clear($jwtBytes, 0, $jwtBytes.Length)

$processExitCode = 1
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = $nodeCommand.Source
$startInfo.WorkingDirectory = $workingDirectory
$startInfo.UseShellExecute = $false
$startInfo.EnvironmentVariables.Clear()
$startInfo.EnvironmentVariables["SystemRoot"] = $systemRoot
$startInfo.EnvironmentVariables["WINDIR"] = $systemRoot
$startInfo.EnvironmentVariables["TEMP"] = $workingDirectory
$startInfo.EnvironmentVariables["TMP"] = $workingDirectory
$startInfo.EnvironmentVariables["PATH"] = (
    "$(Split-Path -Parent $nodeCommand.Source);$systemRoot\System32"
)
$startInfo.EnvironmentVariables["SECURITY_TEST_ENABLED"] = "true"
$startInfo.EnvironmentVariables["NODE_ENV"] = "test"
$startInfo.EnvironmentVariables["MONGODB_URI"] = [string]$testConfig.MongoUri
$startInfo.EnvironmentVariables["PORT"] = "4101"
$startInfo.EnvironmentVariables["HOST"] = "127.0.0.1"
$startInfo.EnvironmentVariables["JWT_SECRET"] = $testJwtSecret
$startInfo.EnvironmentVariables["CORS_ALLOWED_ORIGINS"] = ""
$startInfo.Arguments = '"' + $tsxCli + '" "' + $entryPoint + '"'

try {
    $process = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $process) {
        Stop-ApiLauncher "the isolated API process could not be created"
    }

    try {
        $process.WaitForExit()
        $processExitCode = $process.ExitCode
    }
    finally {
        $process.Dispose()
    }
}
finally {
    [Array]::Clear($jwtBytes, 0, $jwtBytes.Length)
    $testJwtSecret = $null
}

if ($processExitCode -ne 0) {
    Stop-ApiLauncher "the API process exited unsuccessfully (exit code $processExitCode)"
}
