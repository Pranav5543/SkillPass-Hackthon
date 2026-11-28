# Running SkillPass on Windows (step by step)

You need **Docker Desktop** and nothing else. Postgres, Redis, nginx, Node and the web app all run inside Docker.

## 1. Install Docker Desktop (one time, ~10 minutes)

1. Download **Docker Desktop for Windows** from docker.com and run the installer. Keep **"Use WSL 2"** ticked.
2. Restart Windows if it asks you to.
3. Open Docker Desktop and wait until the bottom-left corner says **Engine running** (green).
4. Check it works. Open **PowerShell** (Start menu → type "PowerShell") and run:
   ```powershell
   docker version
   docker compose version
   ```
   Both commands should print version numbers.

> Recommended: 8 GB RAM or more. In Docker Desktop → Settings → Resources, give Docker at least 4 GB.

## 2. Start SkillPass

1. Unzip `skillpass.zip`, for example to `C:\skillpass`.
2. In PowerShell:
   ```powershell
   cd C:\skillpass\skillpass
   docker compose up --build -d
   ```
   The **first run takes 5–10 minutes**: Docker downloads Postgres, Redis, nginx and Node, installs packages and builds the web app. Later starts take about 30 seconds.
3. Check that everything is up:
   ```powershell
   .\check.ps1
   ```
   If Windows refuses to run the script: `powershell -ExecutionPolicy Bypass -File .\check.ps1`
4. Open **http://localhost:8080** in your browser and **sign in**:

   | Account | Role |
   |---|---|
   | `centre.hyd` / `centre.wgl` | Training centres (Hyderabad / Warangal) |
   | `officer.a`, `officer.b` | District officers, Hyderabad (2 must approve) |
   | `officer.c` | District officer, Warangal |
   | `quality` | Quality team |
   | `state.admin` | State Office: final approval, rules, users, System panel |

   The password for all of them is **`SkillPass@2026`**.
   - **Candidates:** use **Candidate sign-in** with a mobile number (State office → Certificates shows them). Read the code from the simulated phone under the form.
   - **Verify a certificate** needs no sign-in.
   - The **Demo guide** tab says which account to use for each step.
   - **To show two officers at once**, use a normal window for `officer.a` and a private/InPrivate window for `officer.b`.

## 3. Showing failures during the demo

Run these in PowerShell, in the project folder:

| What to show | Command |
|---|---|
| Verification survives an outage | `docker compose stop verification-api verification-projector` → use the **Verify & partners** tab or http://localhost:8080/verify (still answers) → `docker compose start verification-api verification-projector` |
| Approvals down, nothing lost | `docker compose stop certificate` → give a final approval in the UI → `docker compose start certificate` → the certificates appear |
| Issuance worker crash | `docker compose kill certificate` while a big batch is being issued → `docker compose start certificate` → the count completes with no duplicates |
| WhatsApp / SMS / partner failures | **System** tab → sliders and switches |
| See what a service is doing | `docker compose logs certificate --tail 50 -f` (Ctrl+C to stop following) |

The **System** tab (signed in as `state.admin`) shows every service's status live (green or red) and the exact stop command for each one.

## 4. Run the automated tests (optional)

```powershell
docker compose --profile tools run --rm tests
```
This runs the test suite inside the Docker network. Tests that need to kill processes (worker crash, outages) are skipped inside a container; they run in the Linux/WSL native mode described in the README. Show those failures live with the commands in section 3.

## 5. Stop, restart, reset

| Action | Command |
|---|---|
| Stop everything (data is kept) | `docker compose stop` |
| Start again | `docker compose up -d` |
| Wipe all data and start fresh (demo data is re-created) | `docker compose down -v` then `docker compose up --build -d` |

## Troubleshooting

| Problem | Fix |
|---|---|
| `port is already allocated` for 8080 | Something else uses port 8080. Close it, or change `"8080:8080"` to `"8090:8080"` in `docker-compose.yml` and open http://localhost:8090 |
| `docker: command not found` / engine not running | Open Docker Desktop and wait for **Engine running** |
| Build fails while downloading packages | Network hiccup: run `docker compose up --build -d` again |
| The page loads but the coloured dots at the top are red | Services are still starting: wait 30–60 s and run `.\check.ps1` |
| A service keeps restarting | `docker compose logs <service> --tail 100` and send me the output |
| WSL 2 errors during the Docker install | Run `wsl --install` in an admin PowerShell, restart, then open Docker Desktop again |
