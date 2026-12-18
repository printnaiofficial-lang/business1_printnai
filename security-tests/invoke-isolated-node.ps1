[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$NodePath,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory,
    [Parameter(Mandatory = $true)][string]$MongoUri,
    [Parameter(Mandatory = $true)][string[]]$NodeArguments
)

$ErrorActionPreference = "Stop"

foreach ($name in @(
    "MONGODB_URI", "DATABASE_URL", "DB_URI", "DB_URL", "MONGO_URL",
    "MONGO_URI", "MONGODB_URL", "MONGO_CONNECTION_STRING",
    "DOTENV_CONFIG_PATH", "NODE_OPTIONS", "NODE_PATH",
    "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET"
)) {
    $inheritedValue = [Environment]::GetEnvironmentVariable($name)
    if (-not [string]::IsNullOrWhiteSpace($inheritedValue)) {
        throw "Isolated Node launch refused inherited environment variable '$name'."
    }
}

$nodeEnvironment = [Environment]::GetEnvironmentVariable("NODE_ENV")
if (-not [string]::IsNullOrWhiteSpace($nodeEnvironment) -and $nodeEnvironment -cne "test") {
    throw "Isolated Node launch requires NODE_ENV to be unset or test."
}
if ($MongoUri -notmatch "^mongodb://(?<host>[^/:?#@]+):(?<port>[0-9]+)/(?<database>[^/?#]+)$" -or
    $Matches["host"] -cne "127.0.0.1" -or
    $Matches["port"] -cne "27018" -or
    $Matches["database"] -cne "printnai_security_test") {
    throw "Isolated Node launch refused a database target outside the approved test host, port, and database."
}
if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
    throw "The configured Node.js executable is missing."
}
if (-not (Test-Path -LiteralPath $WorkingDirectory -PathType Container)) {
    throw "The isolated process working directory is missing."
}
if ($null -eq $NodeArguments -or $NodeArguments.Count -eq 0) {
    throw "At least one Node.js argument is required for the isolated process."
}
foreach ($argument in $NodeArguments) {
    if ($null -eq $argument) {
        throw "The isolated process arguments contain a missing value."
    }
}

function ConvertTo-WindowsCommandLineArgument([string]$Value) {
    $builder = New-Object System.Text.StringBuilder
    [void]$builder.Append([char]34)
    $backslashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq [char]92) {
            $backslashes += 1
            continue
        }
        if ($character -eq [char]34) {
            for ($index = 0; $index -lt (2 * $backslashes + 1); $index++) {
                [void]$builder.Append([char]92)
            }
            [void]$builder.Append([char]34)
        }
        else {
            for ($index = 0; $index -lt $backslashes; $index++) {
                [void]$builder.Append([char]92)
            }
            [void]$builder.Append($character)
        }
        $backslashes = 0
    }
    for ($index = 0; $index -lt (2 * $backslashes); $index++) {
        [void]$builder.Append([char]92)
    }
    [void]$builder.Append([char]34)
    return $builder.ToString()
}

$systemRoot = [Environment]::GetEnvironmentVariable("SystemRoot")
if ([string]::IsNullOrWhiteSpace($systemRoot)) {
    throw "SystemRoot is unavailable; the isolated Node process was not started."
}
$nodeDirectory = Split-Path -Parent $NodePath
$temporaryDirectory = [IO.Path]::GetTempPath()
$jwtBytes = New-Object byte[] 48
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $random.GetBytes($jwtBytes)
}
finally {
    $random.Dispose()
}
$testJwtSecret = [Convert]::ToBase64String($jwtBytes)
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = $NodePath
$startInfo.WorkingDirectory = (Resolve-Path -LiteralPath $WorkingDirectory).Path
$startInfo.UseShellExecute = $false
$environment = $startInfo.EnvironmentVariables
if ($null -eq $environment) {
    [Array]::Clear($jwtBytes, 0, $jwtBytes.Length)
    throw "This PowerShell runtime cannot create an isolated child environment."
}
$environment.Clear()
foreach ($entry in @{
    SystemRoot = $systemRoot
    WINDIR = $systemRoot
    TEMP = $temporaryDirectory
    TMP = $temporaryDirectory
    PATH = "$nodeDirectory;$systemRoot\System32"
    SECURITY_TEST_ENABLED = "true"
    NODE_ENV = "test"
    MONGODB_URI = $MongoUri
    PORT = "4101"
    HOST = "127.0.0.1"
    JWT_SECRET = $testJwtSecret
}.GetEnumerator()) {
    $environment[$entry.Key] = [string]$entry.Value
}
$startInfo.Arguments = (($NodeArguments | ForEach-Object {
    ConvertTo-WindowsCommandLineArgument ([string]$_)
}) -join " ")

$processExitCode = 1
try {
    $process = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $process) {
        throw "The isolated Node.js process could not be started."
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
    throw "The isolated Node.js process failed (exit code $processExitCode)."
}
