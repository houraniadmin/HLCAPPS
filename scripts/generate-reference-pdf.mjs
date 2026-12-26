import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const ROOT = process.cwd();
const OUT_DIR = path.resolve(ROOT, 'docs');
const HTML_PATH = path.resolve(OUT_DIR, '_reference-guide-tmp.html');
const PDF_PATH = path.resolve(OUT_DIR, 'hourani-platform-reference-guide.pdf');

const CHROME_BIN =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Hourani Business Apps — Platform Reference Guide</title>
<style>
  @page {
    size: A4 landscape;
    margin: 10mm 12mm 12mm 12mm;
    @bottom-left {
      content: "Hourani & Partners — Business Applications · Internal Governance Reference";
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 7.5pt;
      color: #64748b;
    }
    @bottom-right {
      content: "Page " counter(page) " of " counter(pages);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 7.5pt;
      color: #64748b;
      font-weight: 600;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    color: #0f172a;
    font-size: 8.5pt;
    line-height: 1.38;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page {
    page-break-after: always;
    break-after: page;
  }
  .page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .cover {
    background: linear-gradient(135deg, #0f2540 0%, #1e3a5f 62%, #284f7d 100%);
    color: #ffffff;
    border-radius: 10px;
    padding: 16px 24px;
    margin-bottom: 10px;
  }
  .cover-eyebrow {
    font-size: 7.5pt;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #cbd5e1;
    font-weight: 600;
    margin-bottom: 6px;
  }
  .cover h1 {
    font-size: 22pt;
    line-height: 1.12;
    margin: 0 0 6px 0;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .cover-sub {
    font-size: 10pt;
    color: #e2e8f0;
    margin: 0 0 12px 0;
    max-width: 820px;
  }
  .cover-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    padding-top: 10px;
    border-top: 1px solid rgba(255,255,255,0.2);
    font-size: 8pt;
    color: #e2e8f0;
  }
  .cover-meta strong { color: #ffffff; }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 12px;
  }
  .kpi {
    border: 1px solid #cbd5e1;
    border-top: 3px solid #1e3a5f;
    border-radius: 6px;
    padding: 8px 11px;
    background: #f8fafc;
  }
  .kpi-val { font-size: 15pt; font-weight: 700; color: #1e3a5f; line-height: 1.1; }
  .kpi-lbl { font-size: 7.5pt; color: #475569; text-transform: uppercase; letter-spacing: 0.06em; margin-top: 3px; font-weight: 600; }
  .kpi-desc { font-size: 7.5pt; color: #64748b; margin-top: 2px; }
  .section-hdr {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    border-bottom: 2px solid #1e3a5f;
    padding-bottom: 5px;
    margin: 0 0 10px 0;
  }
  .section-hdr h2 {
    margin: 0;
    font-size: 13pt;
    color: #0f2540;
    font-weight: 700;
  }
  .section-hdr .tag {
    font-size: 7.2pt;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #475569;
    font-weight: 600;
  }
  .lead {
    font-size: 8.2pt;
    color: #475569;
    margin: 0 0 10px 0;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
  }
  .card {
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 8px 10px;
    background: #ffffff;
    break-inside: avoid;
  }
  .card-muted { background: #f8fafc; }
  .card h3 {
    margin: 0 0 5px 0;
    font-size: 9pt;
    color: #1e3a5f;
    font-weight: 700;
  }
  .card p, .card li {
    font-size: 7.8pt;
    color: #334155;
    margin: 0 0 3px 0;
  }
  .card ul { margin: 3px 0 0 0; padding-left: 15px; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 7.2pt;
    margin-bottom: 6px;
  }
  thead th {
    background: #1e3a5f;
    color: #ffffff;
    text-align: left;
    padding: 5px 5.5px;
    font-weight: 600;
    font-size: 6.9pt;
    letter-spacing: 0.02em;
    border: 1px solid #1e3a5f;
    vertical-align: bottom;
  }
  tbody td {
    padding: 4px 5.5px;
    border: 1px solid #cbd5e1;
    vertical-align: top;
    color: #1e293b;
  }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  .tc { text-align: center; }
  .mono { font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; font-size: 7pt; }
  .badge {
    display: inline-block;
    padding: 1.5px 5.5px;
    border-radius: 3px;
    font-size: 6.7pt;
    font-weight: 700;
    white-space: nowrap;
  }
  .b-yes { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; }
  .b-no { background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0; }
  .b-mask { background: #fef3c7; color: #92400e; border: 1px solid #fde68a; }
  .b-admin { background: #dbeafe; color: #1e40af; border: 1px solid #bfdbfe; }
  .b-lock { background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; }
  .b-cond { background: #e0f2fe; color: #075985; border: 1px solid #bae6fd; }
  .callout {
    border-left: 3.5px solid #b45309;
    background: #fffbeb;
    border-top: 1px solid #fde68a;
    border-right: 1px solid #fde68a;
    border-bottom: 1px solid #fde68a;
    border-radius: 0 5px 5px 0;
    padding: 7px 11px;
    font-size: 7.6pt;
    color: #78350f;
    margin-top: 6px;
  }
  .callout-blue {
    border-left-color: #1e3a5f;
    background: #f0f6fc;
    border-color: #bfdbfe;
    border-left-width: 3.5px;
    color: #1e3a5f;
  }
  .toc-item {
    display: flex;
    justify-content: space-between;
    padding: 2.5px 0;
    border-bottom: 1px dotted #cbd5e1;
    font-size: 7.8pt;
  }
  .toc-item strong { color: #0f2540; }
  .toc-item span { color: #64748b; font-weight: 600; }
  .arch-flow {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 8px;
    margin-top: 8px;
  }
  .arch-box {
    border: 1px solid #94a3b8;
    border-radius: 5px;
    background: #f8fafc;
    padding: 7px 8px;
    text-align: center;
  }
  .arch-box .t { font-weight: 700; color: #1e3a5f; font-size: 7.6pt; }
  .arch-box .d { color: #475569; font-size: 6.9pt; margin-top: 2px; }
</style>
</head>
<body>

<!-- PAGE 1: COVER & OVERVIEW -->
<section class="page">
  <div class="cover">
    <div class="cover-eyebrow">Hourani &amp; Partners · Business Applications</div>
    <h1>Platform Reference Guide</h1>
    <p class="cover-sub">
      Complete governance documentation covering Role-Based Access Control (RBAC), field-level masking,
      intake lifecycle gates (G0–G8), security controls, operational limits, and configuration boundaries.
    </p>
    <div class="cover-meta">
      <div><strong>Workflow Baseline:</strong> wf-v2.1</div>
      <div><strong>Roles Defined:</strong> 12 Institutional Roles</div>
      <div><strong>Effective Date:</strong> December 2026</div>
      <div><strong>Classification:</strong> Internal Governance &amp; Compliance Reference</div>
      <div><strong>Database Security:</strong> PostgreSQL RLS + FORCE RLS</div>
    </div>
  </div>

  <div class="kpi-row">
    <div class="kpi">
      <div class="kpi-val">12 Roles</div>
      <div class="kpi-lbl">RBAC Model</div>
      <div class="kpi-desc">4 privileged · 8 operational/audit roles with Ethical Wall override</div>
    </div>
    <div class="kpi">
      <div class="kpi-val">G0 – G8</div>
      <div class="kpi-lbl">Intake Gate Controls</div>
      <div class="kpi-desc">9 enforced workflow gates with SLA targets &amp; hard exit checks</div>
    </div>
    <div class="kpi">
      <div class="kpi-val">8 MB / 6 MB</div>
      <div class="kpi-lbl">Upload &amp; AI Caps</div>
      <div class="kpi-desc">Max 8 MB file upload · 6 MB automated extraction ceiling</div>
    </div>
    <div class="kpi">
      <div class="kpi-val">5 Years</div>
      <div class="kpi-lbl">Retention Baseline</div>
      <div class="kpi-desc">Anchored from matter opening/closure with Legal Hold support</div>
    </div>
  </div>

  <div class="grid-2">
    <div class="card">
      <h3>Contents</h3>
      <div class="toc-item"><strong>1. Executive Overview &amp; Defense-in-Depth Architecture</strong><span>Page 1</span></div>
      <div class="toc-item"><strong>2. Role Access Matrix — Screens &amp; Intake Request Scope</strong><span>Page 2</span></div>
      <div class="toc-item"><strong>3. Sensitive Data Parameters &amp; Action Permissions Matrix</strong><span>Page 3</span></div>
      <div class="toc-item"><strong>4. Intake Lifecycle Gates (G0–G8), SLAs &amp; Hard Blocks</strong><span>Page 4</span></div>
      <div class="toc-item"><strong>5. Security Controls, Compliance Safeguards &amp; Persistence</strong><span>Page 5</span></div>
      <div class="toc-item"><strong>6. Technical Limits, Operational Caps &amp; Timeouts</strong><span>Page 6</span></div>
      <div class="toc-item"><strong>7. Configurability Boundaries &amp; Governance Summary</strong><span>Page 7</span></div>
    </div>
    <div class="card card-muted">
      <h3>Purpose &amp; Audience</h3>
      <p>This guide serves as the authoritative operational reference for <strong>General Counsel</strong>, <strong>IT Administration</strong>, <strong>Compliance / MLRO</strong>, <strong>Conflicts Counsel</strong>, <strong>Management Committee</strong>, and <strong>Internal / External Auditors</strong>.</p>
      <ul>
        <li>Confirms exactly which screens, fields, and actions each role may access.</li>
        <li>Documents mandatory compliance blocks (AML, sanctions, waivers, tipping-off).</li>
        <li>Details technical limits, file handling, automated extraction timeouts, and retry rules.</li>
        <li>Separates what administrators can configure in the UI from fixed code/RLS guardrails.</li>
      </ul>
    </div>
  </div>

  <div class="card" style="margin-top: 10px;">
    <h3>Defense-in-Depth Architecture Flow</h3>
    <div class="arch-flow">
      <div class="arch-box">
        <div class="t">1. Identity &amp; SSO</div>
        <div class="d">Microsoft 365 Entra OIDC · Local mirrored profile table · Active-user check</div>
      </div>
      <div class="arch-box">
        <div class="t">2. API RBAC &amp; Walls</div>
        <div class="d">Ethical Wall check first · Role/attribute scope · Segregation of Duties</div>
      </div>
      <div class="arch-box">
        <div class="t">3. Field Sanitization</div>
        <div class="d">Masks SoW, SoF, sanctions names, compliance notes &amp; raw JSON per role</div>
      </div>
      <div class="arch-box">
        <div class="t">4. PostgreSQL RLS</div>
        <div class="d">FORCE ROW LEVEL SECURITY · Durable BYTEA docs · Local atomic snapshots</div>
      </div>
      <div class="arch-box">
        <div class="t">5. Audit &amp; Evidence</div>
        <div class="d">Append-only SHA-256 hash chain · Exportable evidence packs &amp; RLS probe</div>
      </div>
    </div>
  </div>

  <div class="callout callout-blue" style="margin-top: 10px;">
    <strong>Core Principle — Deny by Default:</strong> Every internal API route validates caller identity, active Ethical Walls, and role permissions server-side before returning or mutating data. UI visibility never substitutes for server-side or database enforcement.
  </div>
</section>

<!-- PAGE 2: SCREEN & REQUEST SCOPE MATRIX -->
<section class="page">
  <div class="section-hdr">
    <h2>2. Role Access Matrix — Screens &amp; Intake Request Scope</h2>
    <span class="tag">12 Institutional Roles · Navigation &amp; Record-Level Access</span>
  </div>
  <p class="lead">
    Navigation visibility reflects the institutional left sidebar. Request-level access is enforced identically by the Express API
    and PostgreSQL RLS policies. Active <strong>Ethical Walls</strong> override all roles below (including General Counsel, IT Admin, and Management Committee).
  </p>

  <table style="font-size:6.8pt;">
    <thead>
      <tr>
        <th style="width: 19%;">Role &amp; Tier</th>
        <th style="width: 10%;" class="tc">Intake &amp; Conflicts</th>
        <th style="width: 10%;" class="tc">Parties &amp; Walls</th>
        <th style="width: 11%;" class="tc">Compliance &amp; Gov.</th>
        <th style="width: 9%;" class="tc">Lifecycle &amp; Risk</th>
        <th style="width: 9%;" class="tc">Users &amp; Groups</th>
        <th style="width: 9%;" class="tc">Audit &amp; Monitor</th>
        <th style="width: 23%;">Intake Request Scope Rule</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>General Counsel</strong> <span class="badge b-admin">Privileged</span></td>
        <td class="tc"><span class="badge b-yes">Full*</span></td>
        <td class="tc"><span class="badge b-admin">Manage Walls</span></td>
        <td class="tc"><span class="badge b-yes">Full</span> <span style="font-size:6.3pt;color:#64748b;">(No Vault†)</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-admin">Admin (Edit)</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td>All requests (excluding walled matters). Required approver for Ethical Wall Break-Glass.</td>
      </tr>
      <tr>
        <td><strong>IT Administrator</strong> <span class="badge b-admin">Privileged</span></td>
        <td class="tc"><span class="badge b-cond">Scoped*</span></td>
        <td class="tc"><span class="badge b-yes">View</span></td>
        <td class="tc"><span class="badge b-admin">Settings / Forms</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-admin">Admin (Edit)</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td>All requests <strong>except</strong> <span class="mono">highly_confidential</span> (unless active Break-Glass).</td>
      </tr>
      <tr>
        <td><strong>Compliance / MLRO</strong> <span class="badge b-admin">Privileged</span></td>
        <td class="tc"><span class="badge b-yes">Full*</span></td>
        <td class="tc"><span class="badge b-admin">Manage Walls</span></td>
        <td class="tc"><span class="badge b-lock">Full + Vault</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-cond">Read-Only</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td>All requests (excluding walled matters). Exclusive primary access to MLRO Restricted Vault.</td>
      </tr>
      <tr>
        <td><strong>Management Committee</strong> <span class="badge b-admin">Privileged</span></td>
        <td class="tc"><span class="badge b-yes">Full*</span></td>
        <td class="tc"><span class="badge b-yes">View</span></td>
        <td class="tc"><span class="badge b-yes">Escalations</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-cond">Read-Only</span></td>
        <td class="tc"><span class="badge b-cond">Oversight</span></td>
        <td>All requests (excluding walled matters). High-risk acceptance &amp; portfolio sign-off.</td>
      </tr>
      <tr>
        <td><strong>Conflicts Counsel</strong> <span class="badge b-cond">Specialist</span></td>
        <td class="tc"><span class="badge b-yes">Full*</span></td>
        <td class="tc"><span class="badge b-admin">Manage Walls</span></td>
        <td class="tc"><span class="badge b-yes">View / Review</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td>All requests (excluding walled matters). Clearance decisions, waivers &amp; wall governance.</td>
      </tr>
      <tr>
        <td><strong>Conflicts Analyst</strong> <span class="badge b-cond">Specialist</span></td>
        <td class="tc"><span class="badge b-yes">Full*</span></td>
        <td class="tc"><span class="badge b-yes">View / Trees</span></td>
        <td class="tc"><span class="badge b-cond">Limited</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td>All requests (excluding walled matters). Conflict search execution &amp; hit triage.</td>
      </tr>
      <tr>
        <td><strong>KYC / AML Analyst</strong> <span class="badge b-cond">Specialist</span></td>
        <td class="tc"><span class="badge b-yes">Full*</span></td>
        <td class="tc"><span class="badge b-yes">View / UBO</span></td>
        <td class="tc"><span class="badge b-yes">CDD / EDD</span></td>
        <td class="tc"><span class="badge b-yes">Full</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td>All requests (excluding walled matters). CDD/EDD, UBO checks, sanctions disposition.</td>
      </tr>
      <tr>
        <td><strong>Finance &amp; Opening</strong> <span class="badge b-no">Ops</span></td>
        <td class="tc"><span class="badge b-cond">G7 States*</span></td>
        <td class="tc"><span class="badge b-yes">View</span></td>
        <td class="tc"><span class="badge b-cond">Limited</span></td>
        <td class="tc"><span class="badge b-yes">G7 Opening</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td><strong>Only</strong> matters in <span class="mono">Engagement letter</span>, <span class="mono">Opening</span>, or <span class="mono">Open</span> states.</td>
      </tr>
      <tr>
        <td><strong>Responsible Partner</strong> <span class="badge b-no">Practice</span></td>
        <td class="tc"><span class="badge b-cond">Own / Practice*</span></td>
        <td class="tc"><span class="badge b-yes">View</span></td>
        <td class="tc"><span class="badge b-cond">Limited</span></td>
        <td class="tc"><span class="badge b-cond">View</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td>Assigned matters, own submissions (ID or email), or <span class="mono">standard</span> in same practice.</td>
      </tr>
      <tr>
        <td><strong>Fee Earner</strong> <span class="badge b-no">Practice</span></td>
        <td class="tc"><span class="badge b-cond">Own / Practice*</span></td>
        <td class="tc"><span class="badge b-yes">View</span></td>
        <td class="tc"><span class="badge b-cond">Limited</span></td>
        <td class="tc"><span class="badge b-cond">View</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td>Assigned matters, own submissions (ID or email), or <span class="mono">standard</span> in same practice.</td>
      </tr>
      <tr>
        <td><strong>Requester</strong> <span class="badge b-no">Standard</span></td>
        <td class="tc"><span class="badge b-cond">Own / Practice*</span></td>
        <td class="tc"><span class="badge b-yes">View</span></td>
        <td class="tc"><span class="badge b-cond">Limited</span></td>
        <td class="tc"><span class="badge b-cond">View</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-cond">Scoped</span></td>
        <td>Own submissions (<span class="mono">requesterId</span> or <span class="mono">requesterEmail</span>) + same-practice <span class="mono">standard</span>.</td>
      </tr>
      <tr>
        <td><strong>Read-Only Auditor</strong> <span class="badge b-cond">Assurance</span></td>
        <td class="tc"><span class="badge b-cond">Read-Only*</span></td>
        <td class="tc"><span class="badge b-cond">Read-Only</span></td>
        <td class="tc"><span class="badge b-cond">View (No Vault)</span></td>
        <td class="tc"><span class="badge b-cond">Read-Only</span></td>
        <td class="tc"><span class="badge b-cond">Read-Only</span></td>
        <td class="tc"><span class="badge b-yes">Full Read</span></td>
        <td>All requests (excluding walled matters). Zero write, upload, review, or delete permissions.</td>
      </tr>
    </tbody>
  </table>

  <div class="grid-2" style="margin-top: 8px;">
    <div class="card card-muted">
      <h3>* Ethical Wall Override Rule</h3>
      <p>Before evaluating any role grant above, the system checks active Ethical Walls (exclusionary and inclusionary, valid between <span class="mono">startDate</span> and <span class="mono">endDate</span>). If the user is walled out and lacks an active wall-specific Break-Glass approval, access is <strong>strictly denied (403)</strong>. Conflicts hits intersecting walled matters are masked as <em>"Walled Matter Hit"</em>.</p>
    </div>
    <div class="card card-muted">
      <h3>† MLRO Vault Delegation &amp; Last-Admin Lockout Protection</h3>
      <p>Non-MLRO roles (including General Counsel) cannot view the MLRO Restricted Vault unless granted an active, time-bound delegation directly from a <span class="mono">compliance_mlro</span> principal. Additionally, user-management routes prevent deactivating or demoting the <strong>last active</strong> privileged admin (<span class="mono">it_admin</span> / <span class="mono">general_counsel</span>).</p>
    </div>
  </div>
</section>

<!-- PAGE 3: SENSITIVE DATA & ACTIONS MATRIX -->
<section class="page">
  <div class="section-hdr">
    <h2>3. Sensitive Data Parameters &amp; Action Permissions Matrix</h2>
    <span class="tag">Field-Level Masking · Document Operations · Governance Actions</span>
  </div>
  <p class="lead">
    Sensitive fields are stripped or replaced with explicit placeholders on the server before JSON serialization—unauthorized users never receive masked payloads over the network.
  </p>

  <table>
    <thead>
      <tr>
        <th style="width: 14%;">Role</th>
        <th style="width: 9%;" class="tc">Source of Wealth (SoW)</th>
        <th style="width: 9%;" class="tc">Source of Funds (SoF)</th>
        <th style="width: 11%;" class="tc">Sanctions Evidence &amp; Match Names</th>
        <th style="width: 11%;" class="tc">KYC Notes &amp; Raw Extracted JSON</th>
        <th style="width: 9%;" class="tc">MLRO Vault (STR / SAR)</th>
        <th style="width: 10%;" class="tc">Upload / Delete Wrong KYC Doc‡</th>
        <th style="width: 9%;" class="tc">Verify / Commit KYC Doc</th>
        <th style="width: 9%;" class="tc">Portal Link &amp; Client Email</th>
        <th style="width: 9%;" class="tc">Settings / Form Builder</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>General Counsel</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-cond">Delegate Only</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-admin">Edit</span></td>
      </tr>
      <tr>
        <td><strong>IT Administrator</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-admin">Edit</span></td>
      </tr>
      <tr>
        <td><strong>Compliance / MLRO</strong></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-lock">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-admin">Edit</span></td>
      </tr>
      <tr>
        <td><strong>Management Committee</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Conflicts Counsel</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Conflicts Analyst</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>KYC / AML Analyst</strong></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-cond">Delegate Only</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Finance &amp; Opening</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Responsible Partner</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Fee Earner</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Requester</strong></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-mask">Masked</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-yes">Yes</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
      <tr>
        <td><strong>Read-Only Auditor</strong></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-yes">Visible</span></td>
        <td class="tc"><span class="badge b-no">Hidden</span></td>
        <td class="tc"><span class="badge b-no">No</span></td>
        <td class="tc"><span class="badge b-lock">Blocked</span></td>
        <td class="tc"><span class="badge b-lock">Blocked</span></td>
        <td class="tc"><span class="badge b-lock">Blocked</span></td>
        <td class="tc"><span class="badge b-no">View</span></td>
      </tr>
    </tbody>
  </table>

  <div class="grid-3" style="margin-top: 8px;">
    <div class="card card-muted">
      <h3>Exact Masking Placeholders</h3>
      <ul>
        <li><strong>Source of Wealth:</strong> <span class="mono">[Field-Level Protected — KYC/Compliance Only]</span></li>
        <li><strong>Source of Funds:</strong> <span class="mono">[Protected]</span> (visible to Finance &amp; KYC/MLRO/Auditor)</li>
        <li><strong>Screening Evidence:</strong> <span class="mono">[Restricted — Screening Team Only]</span></li>
        <li><strong>UAE/UN Sanctions Match Name:</strong> <span class="mono">[Compliance Screening Match — Details Restricted]</span></li>
      </ul>
    </div>
    <div class="card card-muted">
      <h3>‡ Document Deletion Safeguard</h3>
      <ul>
        <li>Non-verified uploads (<span class="mono">pending_review</span> or <span class="mono">rejected</span>) may be deleted by authorized non-auditor users with inline confirmation.</li>
        <li><strong>Verified</strong> documents are permanently locked from deletion (<span class="mono">403 Forbidden</span>).</li>
        <li>Every upload, re-extract, verification, rejection, and deletion writes an immutable audit event.</li>
      </ul>
    </div>
    <div class="card card-muted">
      <h3>Segregation of Duties (SoD)</h3>
      <p>Any user listed as the request's <strong>Requester</strong> or <strong>Responsible Partner</strong> is programmatically blocked from performing:</p>
      <ul>
        <li><span class="mono">approve_request</span> (G5 Acceptance)</li>
        <li><span class="mono">disposition_conflict</span> (G2 Conflicts)</li>
        <li><span class="mono">approve_urgent_opening</span> (Expedited Opening)</li>
      </ul>
    </div>
  </div>
</section>

<!-- PAGE 4: INTAKE GATES G0–G8 -->
<section class="page">
  <div class="section-hdr">
    <h2>4. Intake Lifecycle Gates (G0–G8), SLAs &amp; Hard Controls</h2>
    <span class="tag">Workflow Configuration Baseline · wf-v2.1</span>
  </div>
  <p class="lead">
    Every client/matter onboarding request progresses through sequential and parallel governance gates. SLA timers scale dynamically by risk band and urgency classification.
  </p>

  <table>
    <thead>
      <tr>
        <th style="width: 6%;" class="tc">Gate</th>
        <th style="width: 14%;">Stage Name</th>
        <th style="width: 18%;">Primary Owner Role</th>
        <th style="width: 8%;" class="tc">Default SLA</th>
        <th style="width: 9%;" class="tc">High-Risk SLA</th>
        <th style="width: 8%;" class="tc">Urgent SLA</th>
        <th style="width: 37%;">Exit Condition &amp; Hard System Enforcement</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td class="tc"><strong>G0</strong></td>
        <td>Submission</td>
        <td>Requester</td>
        <td class="tc mono">4 h</td>
        <td class="tc mono">4 h</td>
        <td class="tc mono">2 h</td>
        <td>Mandatory fields complete, duplicate parties checked, adverse/related parties named or confirmed None.</td>
      </tr>
      <tr>
        <td class="tc"><strong>G1</strong></td>
        <td>Triage</td>
        <td>Intake Team</td>
        <td class="tc mono">4 h</td>
        <td class="tc mono">2 h</td>
        <td class="tc mono">1 h</td>
        <td>Request type, urgency, AML scope, and reviewers confirmed; incomplete submissions returned with reasons (sets gate to <span class="mono">blocked</span>).</td>
      </tr>
      <tr>
        <td class="tc"><strong>G2</strong></td>
        <td>Conflicts</td>
        <td>Conflicts Analyst / Counsel</td>
        <td class="tc mono">8 h</td>
        <td class="tc mono">6 h</td>
        <td class="tc mono">3 h</td>
        <td>Every hit dispositioned; waivers, conditions &amp; ethical walls identified. <strong>Open lawyer circular queries block clearance</strong> (no reply never counts as clear).</td>
      </tr>
      <tr>
        <td class="tc"><strong>G3</strong></td>
        <td>Screening &amp; KYC</td>
        <td>KYC Analyst</td>
        <td class="tc mono">16 h</td>
        <td class="tc mono">12 h</td>
        <td class="tc mono">6 h</td>
        <td>All required parties screened (4 lists: UAE Local, UN Consolidated, PEP, Adverse Media), matches resolved, ID &amp; UBO verified. <strong>Fail-closed on Bridger outage.</strong></td>
      </tr>
      <tr>
        <td class="tc"><strong>G4</strong></td>
        <td>Risk Assessment</td>
        <td>Compliance</td>
        <td class="tc mono">8 h</td>
        <td class="tc mono">6 h</td>
        <td class="tc mono">3 h</td>
        <td>Versioned risk score calculated (0–100), overrides approved, EDD complete if triggered. Fast-track rule may skip G5 only for low-risk existing clients with valid CDD.</td>
      </tr>
      <tr>
        <td class="tc"><strong>G5</strong></td>
        <td>Acceptance</td>
        <td>Partner / GC / Committee</td>
        <td class="tc mono">8 h</td>
        <td class="tc mono">8 h</td>
        <td class="tc mono">2 h</td>
        <td>Formal decision recorded with rationale; SoD enforced. Conditions require owner, due date, and missed-condition consequence.</td>
      </tr>
      <tr>
        <td class="tc"><strong>G6</strong></td>
        <td>Engagement</td>
        <td>Responsible Partner</td>
        <td class="tc mono">40 h</td>
        <td class="tc mono">40 h</td>
        <td class="tc mono">24 h</td>
        <td>Engagement letter signed (or time-limited exception approved); fee, retainer &amp; Outside Counsel Guidelines (OCG) recorded.</td>
      </tr>
      <tr>
        <td class="tc"><strong>G7</strong></td>
        <td>Opening</td>
        <td>Finance &amp; IT</td>
        <td class="tc mono">4 h</td>
        <td class="tc mono">4 h</td>
        <td class="tc mono">2 h</td>
        <td><strong>Hard Blocks:</strong> Pending/missing/expired signed waivers block opening; stale checks (&gt;30 days) trigger auto-recheck; 3E &amp; iManage outages hold fail-closed; walls verified before workspace access.</td>
      </tr>
      <tr>
        <td class="tc"><strong>G8</strong></td>
        <td>Post-Opening</td>
        <td>Compliance</td>
        <td class="tc mono">240 h</td>
        <td class="tc mono">160 h</td>
        <td class="tc mono">72 h</td>
        <td>Post-opening conditions cleared, periodic KYC monitoring scheduled, ethical wall acknowledgements collected.</td>
      </tr>
    </tbody>
  </table>

  <div class="grid-2" style="margin-top: 8px;">
    <div class="card card-muted">
      <h3>Material Change Re-Opening Rules</h3>
      <p>Post-approval material changes automatically reopen affected gates and clear prior sign-offs where required:</p>
      <ul>
        <li><strong>Scope / party changes:</strong> Reopens <span class="mono">G2</span> (Conflicts).</li>
        <li><strong>Ownership / UBO / jurisdiction changes:</strong> Reopens <span class="mono">G2</span>, <span class="mono">G3</span> (KYC), and <span class="mono">G4</span> (Risk), plus <span class="mono">G5</span> if already passed.</li>
        <li><strong>Monitoring alerts:</strong> Escalations can reopen <span class="mono">G3</span> for refresh review.</li>
      </ul>
    </div>
    <div class="card card-muted">
      <h3>Fail-Closed Integration Holds</h3>
      <ul>
        <li><strong>Bridger Insight XG unavailable:</strong> Holds G3 and G7 auto-recheck in <span class="mono">blocked</span> state rather than assuming clear.</li>
        <li><strong>Elite 3E / iManage unavailable:</strong> Holds G7 opening until reconciled; tracks idempotency &amp; correlation keys in integration ledger.</li>
        <li><strong>Sanctions Match Detected (incl. G7 auto-recheck):</strong> Hard-blocks opening and routes confidentially to the MLRO Restricted Vault.</li>
      </ul>
    </div>
  </div>
</section>

<!-- PAGE 5: SECURITY CONTROLS & PERSISTENCE -->
<section class="page">
  <div class="section-hdr">
    <h2>5. Security Controls, Compliance Safeguards &amp; Data Persistence</h2>
    <span class="tag">Defense-in-Depth · Privacy · Auditability</span>
  </div>

  <div class="grid-2">
    <div class="card">
      <h3>1. Ethical Walls (Matter Isolation)</h3>
      <ul>
        <li>Supports both <strong>exclusionary</strong> (block named users) and <strong>inclusionary</strong> (allow only named team) walls with effective <span class="mono">startDate</span> / optional <span class="mono">endDate</span>.</li>
        <li>Evaluated first in both API authorization and PostgreSQL RLS—overrides <span class="mono">general_counsel</span>, <span class="mono">it_admin</span>, and <span class="mono">management_committee</span>.</li>
        <li>Wall intersections during conflict checks display only a masked contact reference.</li>
      </ul>
    </div>
    <div class="card">
      <h3>2. MLRO Vault &amp; Tipping-Off Safeguard</h3>
      <ul>
        <li>Suspicious activity referrals and SAR/STR records are isolated in <span class="mono">mlro_restricted_cases</span>.</li>
        <li>Non-MLRO roles see only the neutral status <strong>“Under Compliance Review”</strong>—no referral reason or AML indicator leaks.</li>
        <li>Onboarding and G7 opening are automatically blocked until MLRO disposition.</li>
      </ul>
    </div>
    <div class="card">
      <h3>3. PostgreSQL Row-Level Security (RLS)</h3>
      <ul>
        <li><strong>ENABLE + FORCE ROW LEVEL SECURITY</strong> enforced across core, KYC, blob, and governance tables.</li>
        <li><span class="mono">REVOKE ALL FROM PUBLIC, anon</span> blocks unauthenticated direct database access.</li>
        <li>Non-recursive RLS policies (<span class="mono">0010</span>) prevent stack-depth recursion while preserving identical Ethical Wall, Break-Glass, and RBAC checks.</li>
        <li>Live RLS verification probe available inside <em>Audit, Security &amp; Monitoring</em>.</li>
      </ul>
    </div>
    <div class="card">
      <h3>4. Immutable SHA-256 Hash-Chained Audit Trail</h3>
      <ul>
        <li>Every state change, upload, review, deletion, portal link, email update, wall update, break-glass grant, and sync run appends a sequenced event.</li>
        <li>Each event hashes <span class="mono">(sequence, timestampUtc, actorId, delegateId, action, object, before/after, reason, correlationId, prevHash)</span> with SHA-256.</li>
        <li>Built-in chain verifier detects any missing, reordered, or altered historical entry.</li>
      </ul>
    </div>
    <div class="card">
      <h3>5. Durable Document Storage &amp; Preview Security</h3>
      <ul>
        <li>Uploaded KYC &amp; portal binaries are stored durably in PostgreSQL <span class="mono">public.kyc_document_blobs</span> (BYTEA, cascade-deleted with review row, RLS-protected).</li>
        <li>Local disk serves as a fast cache; optional Microsoft Graph SharePoint mirroring stores files under <span class="mono">ComplianceOPS/&lt;Ref&gt;/KYC/</span>.</li>
        <li>Binary preview responses enforce <span class="mono">X-Content-Type-Options: nosniff</span> and <span class="mono">Cache-Control: private, no-store</span>.</li>
      </ul>
    </div>
    <div class="card">
      <h3>6. Client Portal Isolation &amp; Email Tracking</h3>
      <ul>
        <li>Public token-authenticated portal exposes <strong>only</strong> client-facing intake/KYC/e-Sign fields (zero internal conflicts, risk scores, or MLRO data).</li>
        <li>Client email address is required before issuing a link, persisted in PostgreSQL (<span class="mono">client_portal_sessions.client_email</span>), editable without rotating the token, and audit-logged.</li>
        <li>Includes one-click pre-filled <span class="mono">mailto:</span> draft without exposing secrets.</li>
      </ul>
    </div>
    <div class="card">
      <h3>7. Entra ID Sync &amp; Local Directory Snapshot</h3>
      <ul>
        <li><strong>New Users Only</strong> mode is enabled by default—sync inserts brand-new active M365 accounts without overwriting existing roles, profiles, or gate permissions.</li>
        <li>Local atomic snapshots (<span class="mono">0o600</span> permissions) safeguard user profiles and intake requests across transient database disconnects.</li>
        <li>Sync header displays compact status only; full diagnostics, API probes, and warnings remain tucked behind the <strong>info (i)</strong> toggle.</li>
      </ul>
    </div>
    <div class="card">
      <h3>8. Break-Glass &amp; Time-Bound Delegations</h3>
      <ul>
        <li><strong>Break-Glass:</strong> Requires explicit reason and duration; <strong>General Counsel</strong> approval is mandatory whenever bypassing an Ethical Wall.</li>
        <li><strong>Delegations:</strong> Require start/expiry timestamps; active delegations from an MLRO principal grant temporary MLRO Vault access.</li>
        <li>All delegated actions record both the actor and principal in the audit chain.</li>
      </ul>
    </div>
  </div>
</section>

<!-- PAGE 6: TECHNICAL LIMITS -->
<section class="page">
  <div class="section-hdr">
    <h2>6. Technical Limits, Operational Caps &amp; Timeouts</h2>
    <span class="tag">System Thresholds · Extraction Engine · Retention</span>
  </div>
  <p class="lead">
    All upload limits, payload ceilings, AI extraction timeouts, link expirations, and retention baselines below are actively enforced on the platform.
  </p>

  <table>
    <thead>
      <tr>
        <th style="width: 28%;">Control / Subsystem</th>
        <th style="width: 22%;">Configured Limit / Value</th>
        <th style="width: 50%;">Enforcement Behavior &amp; Fallback</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>Max KYC / Portal File Upload Size</strong></td>
        <td class="mono">8 MB per file (0 B rejected)</td>
        <td>Validated client-side and rejected cleanly with message before upload if empty or oversized.</td>
      </tr>
      <tr>
        <td><strong>Server JSON Request Body Limit</strong></td>
        <td class="mono">15 MB (HTTP 413 JSON handler)</td>
        <td>Accommodates Base64 overhead (~33%) for 8 MB uploads without HTML 413 failures.</td>
      </tr>
      <tr>
        <td><strong>Supported Upload Formats</strong></td>
        <td class="mono">.pdf .png .jpg .jpeg .docx .doc .txt</td>
        <td>Binary files validated; automated AI extraction runs on PDF, PNG, and JPEG only (<span class="mono">skipped</span> otherwise).</td>
      </tr>
      <tr>
        <td><strong>Automated Extraction Size Ceiling</strong></td>
        <td class="mono">6 MB inline binary</td>
        <td>Files between 6 MB and 8 MB still upload &amp; preview normally; fields fall back to manual entry.</td>
      </tr>
      <tr>
        <td><strong>AI Document Extraction Engine</strong></td>
        <td class="mono">gemini-3.5-flash-lite (35s)<br/>fallback: gemini-helium (25s)</td>
        <td>Uses <span class="mono">thinking_level: "minimal"</span>, <span class="mono">store: false</span>, AbortController cancellation. Auth errors fail fast to manual entry; analyst must always verify before committing.</td>
      </tr>
      <tr>
        <td><strong>Client Portal Link Expiration</strong></td>
        <td class="mono">7 days (168 hours)</td>
        <td>Expired links return HTTP <span class="mono">410 Gone</span>. Regenerating issues a new random 24-hex token.</td>
      </tr>
      <tr>
        <td><strong>Stale Check Auto-Recheck Limit</strong></td>
        <td class="mono">30 days (<span class="mono">recheckAgeLimitDays</span>)</td>
        <td>Conflict/sanctions checks older than 30 days automatically re-run at G7 opening; new hits block opening.</td>
      </tr>
      <tr>
        <td><strong>Urgent Opening Time Cap</strong></td>
        <td class="mono">72 hours (default cap)</td>
        <td>Configurable via compliance settings; auto-suspends overdue urgent openings if enabled.</td>
      </tr>
      <tr>
        <td><strong>Break-Glass Default Duration</strong></td>
        <td class="mono">120 minutes (default)</td>
        <td>Custom duration specified on request; automatically expires once window elapses.</td>
      </tr>
      <tr>
        <td><strong>Record Retention Policy</strong></td>
        <td class="mono">5 years + Legal Hold</td>
        <td>Anchored to opening/closure timestamp; Legal Hold suspends scheduled purging.</td>
      </tr>
      <tr>
        <td><strong>Database Read-Through Sync Throttle</strong></td>
        <td class="mono">10 seconds</td>
        <td>Throttles <span class="mono">GET /api/bootstrap</span> Postgres refreshes to balance freshness and load.</td>
      </tr>
      <tr>
        <td><strong>Audit Trail Cryptography</strong></td>
        <td class="mono">SHA-256 hash chain</td>
        <td>Sequential tamper-evident chain; zero in-place updates or deletes permitted.</td>
      </tr>
      <tr>
        <td><strong>Waiver / Consent File Requirement</strong></td>
        <td class="mono">Signed &amp; non-expired</td>
        <td>Missing, pending, or expired signed waiver copies hard-block G7 matter opening.</td>
      </tr>
      <tr>
        <td><strong>Entra ID Sync Safety Mode</strong></td>
        <td class="mono">New Users Only (default ON)</td>
        <td>Active accounts only (<span class="mono">accountEnabled = true</span>); optional allowlisted guests toggle.</td>
      </tr>
    </tbody>
  </table>
</section>

<!-- PAGE 7: CONFIGURABILITY & GOVERNANCE -->
<section class="page">
  <div class="section-hdr">
    <h2>7. Configurability Boundaries &amp; Governance Summary</h2>
    <span class="tag">Admin Editable vs. Hard-Enforced Guardrails</span>
  </div>
  <p class="lead">
    Assignments, groups, walls, risk rules, and forms are configurable by authorized administrators in the UI. Core RBAC boundaries, field masking, and statutory compliance safeguards are intentionally fixed in application code and PostgreSQL RLS policies.
  </p>

  <div class="grid-2" style="margin-top: 8px;">
    <div class="card">
      <h3>Configurable in the UI Today</h3>
      <ul>
        <li><strong>User Provisioning &amp; Roles:</strong> Assign any of the 12 roles, toggle MFA flag, activate/deactivate accounts, reset SSO binding (<em>IT Admin / GC</em>).</li>
        <li><strong>Security Groups:</strong> Create/edit groups, default roles, restricted flag, and Entra group Object ID links (<em>IT Admin / GC</em>).</li>
        <li><strong>Ethical Walls:</strong> Create exclusionary/inclusionary walls with date windows and member lists (<em>Conflicts Counsel / MLRO / GC</em>).</li>
        <li><strong>Delegations &amp; Break-Glass:</strong> Issue time-bound delegations and temporary emergency access requests.</li>
        <li><strong>Risk Model &amp; Process Rules:</strong> Versioned risk factors, bands, scoring options, and fast-track triggers (<em>Compliance / MLRO / GC</em>).</li>
        <li><strong>Dynamic Form Builder:</strong> Custom intake form fields, labels, and help text (<em>IT Admin / MLRO / GC</em>).</li>
        <li><strong>Synonym Library:</strong> Arabic/Latin transliteration &amp; entity aliases for conflict search.</li>
        <li><strong>Client Portal Contact Email:</strong> Add or update recipient email without rotating active link.</li>
      </ul>
    </div>
    <div class="card card-muted">
      <h3>Fixed in Code &amp; Database Policies (Not UI-Editable)</h3>
      <ul>
        <li><strong>Role-to-Screen Matrix:</strong> Sidebar visibility (e.g., <span class="mono">Users &amp; Groups</span>) is enforced in application code.</li>
        <li><strong>Role-to-Field Masking:</strong> Visibility of <span class="mono">SoW</span>, <span class="mono">SoF</span>, sanctions evidence, compliance notes, and raw JSON.</li>
        <li><strong>Core Role Action Guards:</strong> Who can verify KYC docs, issue portal links, manage users, or approve Ethical Wall Break-Glass.</li>
        <li><strong>MLRO Vault Isolation &amp; Tipping-Off Rules:</strong> Hard-coded and RLS-enforced to prevent accidental exposure.</li>
        <li><strong>Verified Document Lock:</strong> Verified KYC documents cannot be deleted from UI or API.</li>
        <li><strong>Segregation of Duties:</strong> Requester / Responsible Partner can never self-approve or disposition own matter.</li>
        <li><strong>Upload, Body &amp; Extraction Limits:</strong> 8 MB / 15 MB / 6 MB ceilings, 35s+25s timeouts, 7-day portal token TTL.</li>
      </ul>
    </div>
  </div>

  <div class="callout" style="margin-top: 14px;">
    <strong>Governance Note on Secrets &amp; Environment Controls:</strong> Server credentials (<span class="mono">DATABASE_URL</span>, <span class="mono">GEMINI_API_KEY</span>, Microsoft Graph / Entra ID secrets, SharePoint, Bridger Insight XG, Elite 3E, and iManage tokens) live strictly inside server-side environment secrets and are never exposed to client browsers or documented in this manual.
  </div>

  <div class="grid-3" style="margin-top: 14px;">
    <div class="card card-muted">
      <h3>Recommended Admin Review Cadence</h3>
      <ul>
        <li><strong>Quarterly:</strong> Re-certify privileged role holders (<span class="mono">it_admin</span>, <span class="mono">general_counsel</span>, <span class="mono">compliance_mlro</span>).</li>
        <li><strong>Monthly:</strong> Verify active Ethical Walls, expired delegations, and Break-Glass logs.</li>
        <li><strong>Per Change:</strong> Re-run Acceptance Test Suite &amp; Audit Chain Verification.</li>
      </ul>
    </div>
    <div class="card card-muted">
      <h3>Built-in Verification Tools</h3>
      <ul>
        <li><strong>Audit Chain Verifier:</strong> Checks SHA-256 sequence integrity end-to-end.</li>
        <li><strong>PostgreSQL RLS Probe:</strong> Confirms live tenant/wall isolation policies.</li>
        <li><strong>6-Test Acceptance Suite:</strong> Automated compliance guard validation.</li>
      </ul>
    </div>
    <div class="card card-muted">
      <h3>Document Control</h3>
      <ul>
        <li><strong>Baseline:</strong> Workflow <span class="mono">wf-v2.1</span></li>
        <li><strong>Generated:</strong> December 2026</li>
        <li><strong>Distribution:</strong> Authenticated Internal Governance Roles</li>
        <li><strong>Updates:</strong> Regenerate after any RBAC, gate, or limit change.</li>
      </ul>
    </div>
  </div>
</section>

</body>
</html>`;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(HTML_PATH, html, 'utf8');

try {
  execFileSync(
    CHROME_BIN,
    [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--print-to-pdf=${PDF_PATH}`,
      '--no-pdf-header-footer',
      `file://${HTML_PATH}`,
    ],
    { stdio: 'inherit', timeout: 30000 }
  );
  const stat = fs.statSync(PDF_PATH);
  console.log(`PDF_OK path=${PDF_PATH} bytes=${stat.size}`);
} finally {
  try {
    fs.unlinkSync(HTML_PATH);
  } catch {
    // ignore cleanup error
  }
}
