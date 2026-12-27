param(
  # No default address: on the production server the usual ports belong to the live site.
  [Parameter(Mandatory = $true)][string]$AppUrl,
  [Parameter(Mandatory = $true)][string]$BackendUrl,
  [int]$Users = 500,
  [int]$WsUsers = 0,
  [string]$AuthUsersFile = "",
  [string]$AuthToken = "",
  [string]$AuthTripId = ""
)
$ErrorActionPreference = "Stop"
if (-not (Get-Command k6 -ErrorAction SilentlyContinue)) {
  throw "k6 is not installed or not in PATH. Install k6, or run: node .\qa\load\node-load-500.mjs"
}
$env:APP_URL = $AppUrl
$env:BACKEND_URL = $BackendUrl
$env:MAX_USERS = [string]$Users
$env:WS_USERS = [string]$WsUsers
if ($AuthUsersFile) { $env:AUTH_USERS_FILE = (Resolve-Path $AuthUsersFile).Path }
if ($AuthToken) { $env:AUTH_TOKEN = $AuthToken }
if ($AuthTripId) { $env:AUTH_TRIP_ID = $AuthTripId }
Write-Host "[qa500] APP_URL=$AppUrl BACKEND_URL=$BackendUrl users=$Users ws=$WsUsers"
k6 run .\qa\load\k6-platform-500.js
exit $LASTEXITCODE
