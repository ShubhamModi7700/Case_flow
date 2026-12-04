# CaseFlow
 
## Project
- Backend: FastAPI in backend/. Frontend: React + Vite in Fronted/.
- Audit findings: docs/audit_summary.md and docs/audit_findings.md
- Target UI: docs/simulation/pNN.png, one image per simulation page
  (index in docs/simulation/README.md). Look only at the image for
  the page you work on. Do not read the PDF
  (docs/Case-Flow-UX-Simulation-V5.2-Anwaltstest.pdf); it is the
  source of the images only.
- Plan: docs/plan.md
 
## Checks (must stay green)
- Backend test environment: `pip install -r requirements-dev.txt -c constraints.txt`
  from backend/ (pytest lives in requirements-dev.txt, not requirements.txt).
- Backend tests: run `python -m pytest tests -q` from backend/.
  If the active venv has no pytest, use
  C:\Users\ShubhamModi\AppData\Local\Programs\Python\Python313\python.exe
- Frontend: `npx tsc -b` and `npx vitest run` from Fronted/.
- CI (.github/workflows/ci.yml) runs the same checks on GitHub on every
  push to main, on Linux, without .env.
 
## Rules
- Never read, print or edit backend/.env.
- Never run migrations or scripts against a real database.
- Never call real OpenAI or Supabase in tests; mock them.
- Adapt existing code; no rewrites. No new dependencies without asking.
- One work package per session. Show the plan once and wait for my OK.
  Then implement the whole package, including tests and doc updates,
  without stopping. Stop and ask only for:
  - a new dependency,
  - a database schema change (new table, column or index),
  - anything that touches production or a real database,
  - a test that fails and that you cannot fix without changing its intent,
  - a decision that is listed as open in docs/plan.md.
- At the end of a package, report: what changed (files), test results
  (backend and frontend counts), the old-code check, and anything left open.
- Every fix gets a regression test that fails on the old code.
- Do not commit; I commit myself.
- UI text is German.
- Never run ad hoc Python that imports app modules outside pytest
  (no `python -c "from app ..."`); write a temporary test instead.
- Old-code checks: use a scratch copy without .env, as before.
- The git repository is C:\Case_flow\Case_flow (the inner folder).
  For old-code checks use:
  git -C C:\Case_flow\Case_flow archive HEAD backend
  and unpack it into the scratchpad (it contains no .env).
- At the end of a session, remove any scratch copy you created.
  If it contains a junction, remove the junction with
  `cmd /c rmdir` first, then the folder.
- Run vitest from PowerShell, not from Git Bash (Git Bash fails
  with "failed to find the runner").
- Demo-only elements of the simulation (top-bar buttons
  "Nächste 7 Tage", "Demo-Übersicht", footer links, "FIKTIVER
  STAND", pages p11-p22) are not built.