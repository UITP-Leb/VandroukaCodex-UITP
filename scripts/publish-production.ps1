param(
  [string]$Message = "chore: publish production patch"
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$branch = (git branch --show-current).Trim()
if ($branch -ne "deploy") {
  throw "STOP: current branch is '$branch', expected 'deploy'."
}

# A commit whose push failed earlier still has to be published, although the working tree is clean.
$published = git ls-remote origin refs/heads/deploy
if ($LASTEXITCODE -ne 0) { throw "The repository origin does not answer." }
$unpushed = 1 # The first publication creates the branch.
if ($published) {
  git fetch origin deploy
  if ($LASTEXITCODE -ne 0) { throw "git fetch failed." }
  $unpushed = [int](git rev-list --count FETCH_HEAD..HEAD)
  if ([int](git rev-list --count HEAD..FETCH_HEAD) -gt 0) {
    throw "STOP: origin/deploy has commits that are missing here. Get them first: git pull origin deploy"
  }
}

if ($unpushed -eq 0 -and -not (git status --porcelain)) {
  Write-Host "No changes to publish."
  exit 0
}

Write-Host "===== PRODUCTION QA ====="
node qa/run-production-static.mjs
if ($LASTEXITCODE -ne 0) { throw "Production QA failed." }

Write-Host "===== SERVER TYPECHECK / BUILD ====="
npm --prefix server run type-check
if ($LASTEXITCODE -ne 0) { throw "Server type-check failed." }
npm --prefix server run build
if ($LASTEXITCODE -ne 0) { throw "Server build failed." }

Write-Host "===== CLIENT TYPECHECK / BUILD ====="
npm --prefix client run type-check
if ($LASTEXITCODE -ne 0) { throw "Client type-check failed." }
npm --prefix client run build
if ($LASTEXITCODE -ne 0) { throw "Client build failed." }

# Track modifications/deletions to files Git already knows about.
git add -u
if ($LASTEXITCODE -ne 0) { throw "git add -u failed." }

# Add new patch files, while deliberately ignoring known local scratch/output
# directories that have existed in this worktree during development.
$untracked = @(git -c core.quotePath=false ls-files --others --exclude-standard)
foreach ($file in $untracked) {
  $normalized = $file -replace "\\", "/"
  if ($normalized -eq "photo-work" -or $normalized.StartsWith("photo-work/")) { continue }
  if ($normalized -match '^vandrouka_.*_patch(?:/|$)') { continue }
  if ($normalized -like "*.zip") { continue }
  git add -- "$file"
  if ($LASTEXITCODE -ne 0) { throw "Failed to stage $file" }
}

git diff --cached --check
if ($LASTEXITCODE -ne 0) { throw "git diff --cached --check failed." }

$staged = git diff --cached --name-only
if ($staged) {
  Write-Host "===== STAGED FILES ====="
  $staged | ForEach-Object { Write-Host $_ }

  Write-Host "===== COMMIT ====="
  git commit -m "$Message"
  if ($LASTEXITCODE -ne 0) { throw "Commit failed." }
} elseif ($unpushed -eq 0) {
  throw "Nothing safe was staged. Review git status manually."
}

Write-Host "===== PUSH ====="
git push origin deploy
if ($LASTEXITCODE -ne 0) { throw "Push failed." }

Write-Host ""
Write-Host "Pushed to deploy. GitHub Actions now verifies and deploys automatically."
Write-Host "If production deployment fails after the switch begins, the VPS runner restores the previous database + PM2 release automatically."
