# ToxiScreen Hub

A lightweight toxicity screening prototype that queries public online chemistry databases and produces a simple assessment across ToxiScreen hazard triage, PASS/POST, toxicity, mutagenicity, and ADME categories.

## Features

- Search by compound name or SMILES
- Direct SMILES lookup through PubChem when a structure string is entered
- Reported acute toxicity (LD50) values from PubChem Non-Human Toxicity Values shown in the Safety report, labeled as literature data rather than ToxiScreen predictions
- Tool-inspired profile views for PASS/POST-style activity and ToxiScreen hazard triage
- Built-in ADME model v4 that turns PubChem descriptors and SMILES into a SwissADME-style report with six sections:
  - Physicochemical properties (formula, molecular weight, heavy/aromatic atoms, fraction Csp3, H-bond counts, molar refractivity, TPSA)
  - Lipophilicity (PubChem XLogP3 plus ToxiScreen models for iLOGP, WLOGP/Wildman-Crippen, MLOGP and SILICOS-IT-style logP, a transparent fragment estimate, and a ToxiScreen consensus)
  - Water solubility (ESOL, an ESOL variant, a ToxiScreen Ali model 3 implementation, consensus log S, and solubility class)
  - Pharmacokinetics (GI absorption, BBB permeation, P-gp substrate and inhibitor calls, CYP1A2/2C19/2C9/2D6/3A4 inhibition and substrate calls, Caco-2 permeability, plasma-protein binding, renal clearance, half-life, and log Kp)
  - Drug-likeness (Lipinski, Ghose, Veber, Egan, Muegge, and bioavailability score)
  - Medicinal chemistry (PAINS and Brenk alerts, lead-likeness, and synthetic-accessibility estimate)
- Built-in Mutagenicity model v1 that scores Ames-style risk from SMILES structural alerts plus physicochemical modifiers, with per-alert explanations
- Built-in Activity model v2 that produces a broad PASS-style spectrum of 20 predicted bioactivity classes (Pa/Pi) from SMILES chemotype features and physicochemical modifiers
- Curated quick-pick compound examples in the search form, plus a 37-drug dataset (`data/smiles.csv`) for batch testing across the activity classes
- Large batch SMILES upload with deduplication, rapid/steady processing modes, pause/resume, cancellation, progress, and CSV export
- Queries public online sources:
  - PubChem
  - ChEMBL
  - EPA CompTox
- Aggregates the results into a quick screening overview
- Provides a simple web dashboard for reviewing scores
- Role-based access with `tester`, `reviewer`, and `admin` roles

## Run locally

1. Install dependencies:
   npm install
2. Start the app:
   npm start
3. Open the browser at:
   http://localhost:3000

## Project structure

- `app.js` - composition root: middleware, route mounting, cluster startup, graceful shutdown
- `lib/` - shared server modules: SQLite setup (`db.js`), password hashing/tokens (`security.js`), auth and role helpers (`auth.js`), two-tier cache (`cache.js`), rate/concurrency limiters (`limiter.js`), compression, security headers and request logging (`middleware.js`), structured logger (`logger.js`), chemistry source clients (`sources.js`), scoring helpers (`scoring.js`)
- `routes/` - Express routers for predict, auth, assessments, admin, feedback, and health
- `adme.js`, `mutagenicity.js`, `activity.js`, `mlogp.js`, `lipophilicity.js` - deterministic screening models (iLOGP, WLOGP, MLOGP and SILICOS-IT-style lipophilicity)
- `lib/ld50.js` - parser for reported LD50 values from PubChem Non-Human Toxicity Values (literature data, not a prediction)
- `public/` - installable PWA frontend
- `tests/` - Node test suite (`npm test`)

## Configuration

- `PORT` - HTTP port (default `3000`)
- `DB_PATH` - SQLite database file (default `toxicity_app.db`)
- `ADMIN_USERNAME` / `ADMIN_PASSWORD` - seeded admin account; a unique `ADMIN_PASSWORD` is required in production
- `LOG_LEVEL` - `debug`, `info`, `warn`, `error`, or `silent` (default `info`; request logs are emitted as JSON lines)
- `RATE_LIMIT_DISABLED` - set to `true` to bypass rate limiting during local debugging
- `CLUSTER_MODE` / `WEB_CONCURRENCY` - fork workers in production; rate-limit counters are stored in SQLite so limits are shared across workers and restarts

## Deploy with Render

1. Create a new Render Blueprint from this repository, or create a Node Web Service using the settings below. The included Blueprint uses Render's free plan.
2. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` to strong, unique values.
3. Use `npm install` as the build command and `npm start` as the start command.
4. Set the health check path to `/api/health`.
5. Add a paid persistent disk later if you need user accounts and assessments to survive redeploys and restarts.

The included `render.yaml` defines these settings. On the free plan, SQLite data is temporary and can be lost when the service is redeployed or restarted. Use the free deployment for testing and demonstrations until persistent storage is added.

### Roles

- `tester`: run screenings, save personal assessments, and submit feedback.
- `reviewer`: view all saved assessments, export CSV, and update review status and notes.
- `admin`: all reviewer permissions plus user-role management.

Admins can list users with `GET /api/admin/users?token=...` and change a role with `PATCH /api/admin/users/:id/role`, sending `{ "role": "reviewer" }` in the JSON body.

## Install as an app

The deployed website is also an installable Progressive Web App. Open the public HTTPS URL in a supported browser and choose the browser's **Install ToxiScreen** option. On browsers that support the install prompt, the app also shows an **Install app** button in the header.

The installed app still needs an internet connection for public database lookups and server-side accounts. It uses the same URL and backend as the website.

## Public testing

For feedback, testers can open the [GitHub issue form](https://github.com/Jimmy565/toxiscreening/issues/new). Ask them to include the compound entered, the browser/device used, what they expected, what happened, and any screenshot that does not contain private data.

## ADME model API

`POST /api/adme` runs the model directly. Send either PubChem-style descriptors or a compound query:

```json
{
  "molecularWeight": 180.16,
  "xlogp": 1.2,
  "tpsa": 63.6,
  "hBondDonors": 1,
  "hBondAcceptors": 4,
  "rotatableBonds": 3,
  "smiles": "CC(=O)OC1=CC=CC=C1C(=O)O"
}
```

or `{ "query": "aspirin" }` to resolve descriptors through PubChem first. The response includes the full ADME profile, descriptor coverage, model confidence, and an ADME risk score (higher = more liabilities to review). Every `/api/predict` compound result also includes the same `adme` object.

The v4 profile is organized into six SwissADME-style sections: `physicochemical`, `lipophilicity`, `waterSolubility`, `pharmacokinetics`, `drugLikeness`, and `medicinalChemistry`. The `pharmacokinetics` section now also reports `pgpInhibitor`, `cypSubstrates`, `caco2`, `proteinBinding`, `renalClearance`, and `halfLife`. Backward-compatible headline fields (`solubility`, `giAbsorption`, `bbbPermeant`, `pgpSubstrate`, `cypRisk`, `logKp`, and `score`) remain available, and the new process results are mirrored at the top level for convenience.

The model is transparent and rule-based. It is not a trained QSAR model, a validated regulatory prediction, or an official SwissADME calculation. WLOGP implements the published Wildman-Crippen (1999) atom-contribution method; iLOGP is a ToxiScreen solvation-inspired approximation and SILICOS-IT is a ToxiScreen fragment-based approximation (the commercial SILICOS-IT engine is not reproduced). MLOGP and Ali log S are ToxiScreen implementations of their published equations, computed from SMILES and from XLogP3/TPSA respectively; structure-based lipophilicity models are reported as `N/A` for unsupported SMILES features and Ali log S is `N/A` when XLogP3 or TPSA is missing. Fragment logP, molar refractivity, and the ESOL variant are labeled ToxiScreen estimates. Renal clearance and half-life are explicitly low-confidence structure-only heuristics.

## Mutagenicity model API

`POST /api/mutagenicity` runs the structure-based Ames-style mutagenicity model directly. Send PubChem-style descriptors and (ideally) a SMILES string:

```json
{
  "molecularWeight": 123.11,
  "xlogp": 1.85,
  "tpsa": 45.8,
  "smiles": "O=[N+]([O-])c1ccccc1"
}
```

or `{ "query": "nitrobenzene" }` to resolve descriptors through PubChem first. The response includes the probability, 0-100 risk score, Negative/Equivocal/Positive classification, every matched structural alert, descriptor modifiers, coverage, confidence, and the transparent logistic decision terms. Every `/api/predict` compound result also includes the same `mutagenicity` object, and the compound risk score is overridden with the model score when a structure is available. Sequence inputs keep the sequence heuristic and return `mutagenicity: null`.

The model matches literature-motivated SMILES toxicophores (nitro, azo, epoxide, aromatic amine, sulfonate ester, and similar alerts) and combines them with small physicochemical modifiers in a logistic score. It is a transparent decision-support heuristic, not a trained QSAR classifier, an Ames assay, or a regulatory prediction.

## Activity model API

`POST /api/activity` runs the structure-based activity model directly. Send PubChem-style descriptors and (ideally) a SMILES string:

```json
{
  "molecularWeight": 180.16,
  "xlogp": 1.2,
  "tpsa": 63.6,
  "smiles": "CC(=O)OC1=CC=CC=C1C(=O)O"
}
```

or `{ "query": "aspirin" }` to resolve descriptors through PubChem first. The response includes an overall activity score and classification, model confidence, descriptor coverage, and a sorted `profiles` array of PASS-style classes with Pa/Pi, matched features, and the per-class logistic decision terms. Every `/api/predict` compound result also includes the same `activity` object, and the compound activity score is overridden with the model score when a structure is available. Sequence inputs keep the sequence heuristic and return `activity: null`.

The model covers 20 PASS-style chemotype classes: anti-inflammatory, kinase, antimicrobial, antifungal, antimalarial, antidiabetic, cardiovascular, CNS/GPCR, antidepressant, opioid, antihistamine, antipsychotic, anticoagulant, antiulcer, cytotoxicity, antioxidant, endocrine, DNA interaction, nucleoside/antiviral, and membrane/surfactant. Physicochemical modifiers only apply once a structural feature for a class has matched, so a plain aromatic ring is not reported as an activity. It is a transparent decision-support heuristic, not a PASS/POST replacement, a trained QSAR classifier, or an experimental result.

## Notes

This is a prototype for data aggregation and screening workflow demonstration. It is not a regulatory toxicology model or a substitute for validated QSAR or experimental testing. Do not use the default local admin credentials in a deployed environment.

The profile names describe the workflow shape only. The app does not claim to reproduce official Way2Drug or SwissADME models and keeps its own ToxiScreen terminology throughout.
