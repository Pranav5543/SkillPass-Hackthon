# SkillPass health check for Windows (PowerShell).  Run from the project folder:   .\check.ps1
# If Windows blocks it:  powershell -ExecutionPolicy Bypass -File .\check.ps1
$ErrorActionPreference = "SilentlyContinue"
Write-Host "`nSkillPass status`n================" -ForegroundColor Cyan

$docker = docker version --format '{{.Server.Version}}' 2>$null
if (-not $docker) { Write-Host "[X] Docker is not running. Start Docker Desktop and wait until it says 'Engine running'." -ForegroundColor Red; exit 1 }
Write-Host "[OK] Docker engine $docker" -ForegroundColor Green

$checks = @(
  @{ Name = "Web app (edge)";        Url = "http://localhost:8080/" },
  @{ Name = "identity (sign-in)";    Url = "http://localhost:8080/api/identity/health" },
  @{ Name = "batch-workflow";        Url = "http://localhost:8080/api/batch/health" },
  @{ Name = "certificate";           Url = "http://localhost:8080/api/cert/health" },
  @{ Name = "verification-api";      Url = "http://localhost:8080/api/verify/health" },
  @{ Name = "notification";          Url = "http://localhost:8080/api/notify/health" },
  @{ Name = "WhatsApp/SMS/partner mocks"; Url = "http://localhost:8080/api/mocks/health" },
  @{ Name = "Public verify page";    Url = "http://localhost:8080/verify" }
)
$allUp = $true
foreach ($c in $checks) {
  try { $r = Invoke-WebRequest -Uri $c.Url -UseBasicParsing -TimeoutSec 5; $ok = $r.StatusCode -eq 200 } catch { $ok = $false }
  if ($ok) { Write-Host ("[OK] " + $c.Name) -ForegroundColor Green } else { Write-Host ("[..] " + $c.Name + " not answering yet") -ForegroundColor Yellow; $allUp = $false }
}

try {
  $courses = Invoke-RestMethod -Uri "http://localhost:8080/api/batch/courses" -TimeoutSec 5
  if ($courses.Count -gt 0) { Write-Host "[OK] Demo data loaded ($($courses.Count) courses)" -ForegroundColor Green } else { Write-Host "[..] Demo data not loaded yet (seed still running?)" -ForegroundColor Yellow; $allUp = $false }
} catch { $allUp = $false }

Write-Host ""
docker compose ps --format "table {{.Service}}\t{{.State}}\t{{.Status}}"
Write-Host ""
if ($allUp) { Write-Host "Everything is up. Open http://localhost:8080 and sign in (e.g. state.admin / SkillPass@2026)" -ForegroundColor Green }
else { Write-Host "Not ready yet. First start can take a few minutes; run .\check.ps1 again. If something keeps failing: docker compose logs <service> --tail 50" -ForegroundColor Yellow }
