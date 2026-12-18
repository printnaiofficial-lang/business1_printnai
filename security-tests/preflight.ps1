[CmdletBinding()]
param(
    [switch]$PassThru
)

$ErrorActionPreference = "Stop"

function Stop-Preflight([string]$Reason) {
    throw "Security test preflight failed: $Reason"
}

$configPath = Join-Path $PSScriptRoot "test-config.env"
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    Stop-Preflight "the dedicated test configuration file is missing"
}

$allowedKeys = @("SECURITY_TEST_ENABLED", "MONGODB_URI")
$config = @{}

foreach ($line in [System.IO.File]::ReadLines($configPath)) {
    $trimmedLine = $line.Trim()
    if (-not $trimmedLine -or $trimmedLine.StartsWith("#")) {
        continue
    }

    if ($trimmedLine -notmatch "^(?<key>[A-Z][A-Z0-9_]*)=(?<value>.*)$") {
        Stop-Preflight "the test configuration contains an invalid entry"
    }

    $key = $Matches["key"]
    if ($allowedKeys -notcontains $key) {
        Stop-Preflight "the test configuration contains a disallowed key: $key"
    }
    if ($config.ContainsKey($key)) {
        Stop-Preflight "the test configuration contains a duplicate key: $key"
    }

    $config[$key] = $Matches["value"].Trim()
}

if ($config.Count -ne $allowedKeys.Count) {
    Stop-Preflight "the test configuration must define only the required keys"
}
if ($config["SECURITY_TEST_ENABLED"] -cne "true") {
    Stop-Preflight "SECURITY_TEST_ENABLED must be explicitly set to true"
}

foreach ($name in @(
    "MONGODB_URI", "DATABASE_URL", "DB_URI", "DB_URL", "MONGO_URL",
    "MONGO_URI", "MONGODB_URL", "MONGO_CONNECTION_STRING",
    "DOTENV_CONFIG_PATH", "NODE_OPTIONS", "NODE_PATH",
    "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET"
)) {
    $inheritedValue = [Environment]::GetEnvironmentVariable($name)
    if (-not [string]::IsNullOrWhiteSpace($inheritedValue)) {
        Stop-Preflight "inherited test-incompatible environment variable '$name' is set; clear it before continuing"
    }
}

$nodeEnvironment = [Environment]::GetEnvironmentVariable("NODE_ENV")
if (
    -not [string]::IsNullOrWhiteSpace($nodeEnvironment) -and
    $nodeEnvironment -cne "test"
) {
    Stop-Preflight "NODE_ENV must be unset or set to test"
}

$uriPattern = "^mongodb://(?<host>[^/:?#@]+):(?<port>[0-9]+)/(?<database>[^/?#]+)$"
if ($config["MONGODB_URI"] -notmatch $uriPattern) {
    Stop-Preflight "MONGODB_URI must be a plain local test URI without credentials or options"
}

$hostName = $Matches["host"]
$port = $Matches["port"]
$database = $Matches["database"]

if ($hostName -cne "127.0.0.1") {
    Stop-Preflight "MONGODB_URI must use the explicitly permitted host 127.0.0.1"
}
if ($port -ceq "27017" -or $port -cne "27018") {
    Stop-Preflight "MONGODB_URI must use test port 27018 and must not use port 27017"
}
if ($database -cne "printnai_security_test") {
    Stop-Preflight "MONGODB_URI must select database printnai_security_test"
}

$result = [pscustomobject]@{
    ConfigPath = $configPath
    MongoUri   = $config["MONGODB_URI"]
    Host       = $hostName
    Port       = $port
    Database   = $database
}

if ($PassThru) {
    return $result
}

Write-Output "Security test preflight passed. Connection details withheld."
