// ULETrack — "notify" Edge Function (Supabase)
// Sends release updates, new-request alerts and the Friday summary via Resend.
// Called only by the database (stage5-notifications.sql) with a shared secret.
//
// Secrets to set in Supabase → Edge Functions → Secrets:
//   RESEND_API_KEY   (required)
//   NOTIFY_FROM      (optional, default "ULETrack <notify@uletrack.com>")
//   SITE_URL         (optional, default "https://uletrack.com")
//   NOTIFY_FROM_VPES (optional, default "VPES Track <notify@uletrack.com>")
//   SITE_URL_VPES    (optional, default SITE_URL + "/vpes")
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.

const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const RESEND_URL = Deno.env.get("RESEND_URL") ?? "https://api.resend.com";
const FROM = Deno.env.get("NOTIFY_FROM") ?? "ULETrack <notify@uletrack.com>";
const SITE = (Deno.env.get("SITE_URL") ?? "https://uletrack.com").replace(/\/$/, "");
// Two sides, one database (security/stage6): each job and login is 'ule' or 'vpes'.
// Until Stage 6 is installed nothing has a side, so everything is ULE.
const BRANDS = {
  ule: { app: "ULETrack", co: "ULE Group", foot: "ULE Group · Powered by Partnerships", from: FROM, site: SITE,
    blue: "#0C4DA2", gold: "#FBCA0F",
    head: `<img src="${SITE}/brand/logo-onblue.png" width="96" alt="ULE Group" style="display:inline-block;vertical-align:middle">
    <span style="color:#fff;font-size:16px;font-weight:bold;vertical-align:middle;margin-left:10px">ULETrack</span>` },
  vpes: { app: "VPES Track", co: "Villa Park Electrical Supply", foot: "Villa Park Electrical Supply · A ULE Group Company · 420 W. North Ave, Addison, IL · (630) 629-3990",
    from: Deno.env.get("NOTIFY_FROM_VPES") ?? "VPES Track <notify@uletrack.com>", site: (Deno.env.get("SITE_URL_VPES") ?? `${SITE}/vpes`).replace(/\/$/, ""),
    blue: "#224289", gold: "#FAD02C",
    head: `<img src="${SITE}/vpes/brand/logo-email.png" width="230" alt="Villa Park Electrical Supply" style="display:block">` },
};
type Brand = typeof BRANDS.ule;
const brandOf = (x?: { side?: string } | null): Brand => (x?.side === "vpes" ? BRANDS.vpes : BRANDS.ule);
const onSide = (u: { side?: string }, side: string) => (u.side ?? "ule") === side || u.side === "both";
// A login that uses both sides can have a separate address for VPES (security/stage7)
const mailFor = (u: { email?: string; email_vpes?: string }, side: string) => (side === "vpes" && validEmail(u.email_vpes) ? u.email_vpes : u.email);
const NOW = () => { const v = Deno.env.get("NOTIFY_NOW"); return v ? new Date(v) : new Date(); };

// ── Database (service role: bypasses row security; this code runs server-side only) ──
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) },
  });
  if (!r.ok) throw new Error(`DB ${r.status} ${path}: ${await r.text()}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const inList = (xs: (string | number)[]) => `(${xs.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(",")})`;
const enc = encodeURIComponent;

// ── Helpers ──
type U = { id: string; username: string; role: string; email?: string; company?: string; notify_pref?: string; notify_requests?: boolean; rep_name?: string; rep_phone?: string; rep_email?: string; side?: string; email_vpes?: string };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const n = (x: unknown) => (parseInt(String(x)) || 0).toLocaleString("en-US");
const fmtDate = (d?: string | null) => {
  if (!d) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : d;
};
const validEmail = (e?: string | null) => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
function uniqEmails(list: (string | null | undefined)[]) {
  const seen = new Set<string>(); const out: string[] = [];
  for (const e of list) { if (!validEmail(e)) continue; const k = e!.trim().toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(e!.trim()); } }
  return out;
}

// Customer logins on a job who want emails (prefs: all | weekly | off)
async function customerRecipients(jobId: string, prefs: string[]): Promise<U[]> {
  const asn = await db(`job_assignments?job_id=eq.${enc(jobId)}&select=user_id`);
  const ids = asn.map((a: { user_id: string }) => a.user_id);
  if (!ids.length) return [];
  const us: U[] = await db(`users?id=in.${enc(inList(ids))}&role=eq.customer&select=id,username,email,company,notify_pref,rep_name,rep_phone,rep_email`);
  return us.filter((u) => validEmail(u.email) && prefs.includes(u.notify_pref ?? "all"));
}

async function jobProgress(jobId: string) {
  const items = await db(`job_items?job_id=eq.${enc(jobId)}&select=item_name,total_qty,co_type`);
  const rels = await db(`releases?job_id=eq.${enc(jobId)}&select=item_id,qty`);
  const releasable = new Set(items.filter((i: any) => i.co_type !== "deduct").map((i: any) => i.item_name));
  const total = items.reduce((s: number, i: any) => s + (i.co_type === "deduct" ? -1 : 1) * (parseInt(i.total_qty) || 0), 0);
  const released = rels.filter((r: any) => releasable.has(r.item_id)).reduce((s: number, r: any) => s + (parseInt(r.qty) || 0), 0);
  return { total, released, pct: total > 0 ? Math.round((released / total) * 100) : 0 };
}

// ── Email layout ──
function meter(pct: number, b: Brand) {
  const p = Math.max(0, Math.min(100, pct));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:6px 0 2px"><tr>
    <td style="height:10px;width:${p}%;background:${b.gold};border-radius:3px 0 0 3px;font-size:0;line-height:0">&nbsp;</td>
    <td style="height:10px;width:${100 - p}%;background:#e3e3e3;border-radius:0 3px 3px 0;font-size:0;line-height:0">&nbsp;</td></tr></table>`;
}
function layout(b: Brand, opts: { preheader: string; heading: string; sub?: string; body: string; cta?: { label: string; url: string }; footerNote?: string }) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f8;font-family:Helvetica,Arial,sans-serif;color:#3B3A3A">
<span style="display:none!important;opacity:0;color:transparent;max-height:0;overflow:hidden">${esc(opts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f8;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e3e3e3">
  <tr><td style="background:${b.blue};padding:18px 24px">
    ${b.head}
  </td></tr>
  <tr><td style="height:4px;background:${b.gold};font-size:0;line-height:0">&nbsp;</td></tr>
  <tr><td style="padding:26px 24px 8px">
    <div style="font-size:21px;font-weight:bold;line-height:1.25;color:#3B3A3A">${esc(opts.heading)}</div>
    ${opts.sub ? `<div style="font-size:14px;color:#626161;margin-top:6px">${opts.sub}</div>` : ""}
  </td></tr>
  <tr><td style="padding:10px 24px 8px;font-size:14px;line-height:1.5">${opts.body}</td></tr>
  ${opts.cta ? `<tr><td style="padding:14px 24px 26px"><a href="${opts.cta.url}" style="display:inline-block;background:${b.blue};color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:12px 20px;border-radius:10px">${esc(opts.cta.label)}</a></td></tr>` : ""}
  <tr><td style="padding:16px 24px 22px;border-top:1px solid #e3e3e3;font-size:12px;color:#8c8b8b;line-height:1.5">
    ${opts.footerNote ? opts.footerNote + "<br>" : ""}
    ${b.foot} · <a href="${b.site}/?settings=email" style="color:#8c8b8b">Email settings</a>
  </td></tr>
</table></td></tr></table></body></html>`;
}
const itemTable = (rows: string[][], heads: string[]) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;margin-top:6px">
  <tr>${heads.map((h, i) => `<td style="padding:7px 6px;border-bottom:2px solid #3B3A3A;font-weight:bold;${i ? "text-align:right" : ""}">${esc(h)}</td>`).join("")}</tr>
  ${rows.map((r) => `<tr>${r.map((c, i) => `<td style="padding:7px 6px;border-bottom:1px solid #e3e3e3;${i ? "text-align:right;white-space:nowrap" : ""}">${c}</td>`).join("")}</tr>`).join("")}</table>`;
const repLine = (b: Brand, u?: U) => u && (u.rep_name || u.rep_email || u.rep_phone)
  ? `Questions? Your ${b === BRANDS.vpes ? "VPES" : b.co} rep: <b>${esc(u.rep_name ?? "")}</b>${u.rep_phone ? ` · ${esc(u.rep_phone)}` : ""}${u.rep_email ? ` · <a href="mailto:${esc(u.rep_email)}" style="color:${b.blue}">${esc(u.rep_email)}</a>` : ""}` : "";

// ── Resend ──
type Mail = { from: string; to: string[]; subject: string; html: string; reply_to?: string };
async function sendAll(mails: Mail[]) {
  const results: string[] = [];
  for (let i = 0; i < mails.length; i += 100) {
    const batch = mails.slice(i, i + 100).map((m) => ({ from: m.from, to: m.to, subject: m.subject, html: m.html, ...(m.reply_to ? { reply_to: m.reply_to } : {}) }));
    const r = await fetch(`${RESEND_URL}/emails/batch`, { method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(batch) });
    const t = await r.text();
    if (!r.ok) throw new Error(`Resend ${r.status}: ${t}`);
    results.push(`sent ${batch.length}`);
  }
  return results.join(", ") || "nothing to send";
}

// ── Builders ──
async function buildReleaseMails(jobId: string, rowIds: string[], delivered: boolean, skip: Set<string> = new Set()): Promise<Mail[]> {
  const [job] = await db(`jobs?id=eq.${enc(jobId)}&select=*`);
  if (!job) return [];
  const b = brandOf(job);
  const rels = await db(`releases?id=in.${enc(inList(rowIds))}&select=item_id,qty,status,release_name,release_date,requested_by_name`);
  if (!rels.length) return [];
  const recips = (await customerRecipients(jobId, ["all"])).filter((u) => delivered || !skip.has(u.email!.trim().toLowerCase()));
  if (!recips.length) return [];
  const prog = await jobProgress(jobId);
  const name = rels.find((r: any) => r.release_name)?.release_name;
  const units = rels.reduce((s: number, r: any) => s + (parseInt(r.qty) || 0), 0);
  const what = name ? name : `${rels.length} item${rels.length === 1 ? "" : "s"}`;
  const heading = delivered ? `${what} was delivered` : `${what} was released`;
  const reqBy = rels.find((r: any) => r.requested_by_name)?.requested_by_name;
  const body = `<div>${rels.length} item${rels.length === 1 ? "" : "s"} · ${n(units)} units${reqBy ? ` · requested by ${esc(reqBy)}` : ""}</div>
    ${itemTable(rels.slice(0, 25).map((r: any) => [esc(r.item_id), n(r.qty)]), ["Item", "Qty"])}
    ${rels.length > 25 ? `<div style="color:#8c8b8b;font-size:12px;margin-top:6px">+ ${rels.length - 25} more in ${b.app}</div>` : ""}
    <div style="margin-top:20px;font-weight:bold">${esc(job.name)} is ${prog.pct}% released</div>${meter(prog.pct, b)}
    <div style="font-size:12px;color:#8c8b8b">${n(prog.released)} of ${n(prog.total)} units</div>`;
  return recips.map((u) => ({
    from: b.from, to: [u.email!],
    subject: `${job.name}: ${heading}`,
    reply_to: validEmail(u.rep_email) ? u.rep_email : undefined,
    html: layout(b, { preheader: `${what} · ${n(units)} units · ${job.name}`, heading, sub: `${esc(job.name)}${job.customer ? ` · ${esc(job.customer)}` : ""}`, body,
      cta: { label: `View in ${b.app}`, url: `${b.site}/?job=${enc(jobId)}` }, footerNote: repLine(b, u) }),
  }));
}

async function buildRequestMails(group: string): Promise<Mail[]> {
  const lines = await db(`release_requests?request_group=eq.${enc(group)}&select=*`);
  if (!lines.length) return [];
  const r0 = lines[0];
  const [job] = await db(`jobs?id=eq.${enc(r0.job_id)}&select=*`);
  const b = brandOf(job), side = b === BRANDS.vpes ? "vpes" : "ule";
  const requester: U | undefined = r0.requested_by ? (await db(`users?id=eq.${enc(r0.requested_by)}&select=id,username,company,rep_name,rep_email`))[0] : undefined;
  // only this side's team hears about it
  const staff: U[] = (await db(`users?role=neq.customer&select=*`)).filter((s: U) => onSide(s, side));
  let to = uniqEmails([requester?.rep_email, ...staff.filter((s) => s.notify_requests).map((s) => mailFor(s, side))]);
  if (!to.length) to = uniqEmails(staff.filter((s) => s.role === "admin").map((s) => mailFor(s, side))); // nobody set up yet → admins
  if (!to.length) return [];
  const who = r0.requester_name || r0.requested_by_username || "A customer";
  const company = r0.company || job?.customer || "";
  const units = lines.reduce((s: number, l: any) => s + (parseInt(l.qty) || 0), 0);
  const contact = [r0.requester_phone, r0.requester_email].filter(Boolean).map(esc).join(" · ");
  const body = `<div><b>${esc(who)}</b>${company ? ` at ${esc(company)}` : ""} requested ${lines.length} item${lines.length === 1 ? "" : "s"} (${n(units)} units).</div>
    ${contact ? `<div style="color:#626161;margin-top:2px">${contact}</div>` : ""}
    ${itemTable(lines.map((l: any) => [esc(l.item_id), n(l.qty)]), ["Item", "Qty"])}
    <div style="margin-top:14px">${r0.release_name ? `Release name: <b>${esc(r0.release_name)}</b><br>` : ""}${r0.needed_by ? `Needed on site by: <b>${fmtDate(r0.needed_by)}</b><br>` : ""}${r0.note ? `Note: “${esc(r0.note)}”` : ""}</div>`;
  return [{
    from: b.from, to, subject: `New release request: ${job?.name ?? r0.job_id}${company ? ` (${company})` : ""}`,
    reply_to: validEmail(r0.requester_email) ? r0.requester_email : undefined,
    html: layout(b, { preheader: `${who} requested ${lines.length} item(s) on ${job?.name ?? ""}`, heading: `New release request`, sub: `${esc(job?.name ?? r0.job_id)}${company ? ` · ${esc(company)}` : ""}`,
      body, cta: { label: "Open requests", url: `${b.site}/?job=${enc(r0.job_id)}&requests=1` } }),
  }];
}

async function buildWeekly(): Promise<Mail[]> {
  const since = new Date(NOW().getTime() - 7 * 86400000).toISOString().slice(0, 10);
  const users: U[] = await db(`users?role=eq.customer&notify_pref=in.(all,weekly)&select=*`);
  const mails: Mail[] = [];
  for (const u of users.filter((x) => validEmail(x.email))) {
    const b = brandOf(u);
    const asn = await db(`job_assignments?user_id=eq.${enc(u.id)}&select=job_id`);
    if (!asn.length) continue;
    const jobs = await db(`jobs?id=in.${enc(inList(asn.map((a: any) => a.job_id)))}&select=*&order=name.asc`);
    const sections: string[] = [];
    for (const job of jobs) {
      const week = await db(`releases?job_id=eq.${enc(job.id)}&release_date=gte.${since}&select=item_id,qty,release_name,bulk_id,release_date&order=release_date.desc`);
      const open = await db(`release_requests?job_id=eq.${enc(job.id)}&status=eq.open&select=request_group`);
      if (!week.length && !open.length) continue; // quiet job → leave it out
      const prog = await jobProgress(job.id);
      const groups = new Map<string, { name: string; units: number; items: number; date: string }>();
      for (const r of week) {
        const k = r.release_name || r.bulk_id || `${r.item_id}|${r.release_date}`;
        const g = groups.get(k) ?? { name: r.release_name || (r.bulk_id ? "Bulk release" : r.item_id), units: 0, items: 0, date: r.release_date };
        g.units += parseInt(r.qty) || 0; g.items++; groups.set(k, g);
      }
      const openN = new Set(open.map((o: any) => o.request_group)).size;
      sections.push(`<div style="margin:18px 0 6px;font-size:16px;font-weight:bold">${esc(job.name)}</div>
        <div style="font-size:13px;color:#626161">${prog.pct}% released · ${n(prog.released)} of ${n(prog.total)} units${openN ? ` · ${openN} open request${openN === 1 ? "" : "s"}` : ""}</div>${meter(prog.pct, b)}
        ${groups.size ? itemTable([...groups.values()].map((g) => [`${esc(g.name)} <span style="color:#8c8b8b">· ${fmtDate(g.date)}</span>`, `${g.items} item${g.items === 1 ? "" : "s"}`, n(g.units)]), ["Released this week", "Items", "Units"])
          : `<div style="font-size:13px;color:#8c8b8b;margin-top:6px">No releases this week.</div>`}
        <div style="margin-top:8px"><a href="${b.site}/?job=${enc(job.id)}" style="color:${b.blue};font-size:13px">Open ${esc(job.name)}</a></div>`);
    }
    if (!sections.length) continue;
    mails.push({
      from: b.from, to: [u.email!], subject: `Your weekly ${b.app} summary`,
      reply_to: validEmail(u.rep_email) ? u.rep_email : undefined,
      html: layout(b, { preheader: `This week's releases on your jobs`, heading: "Your week in releases", sub: `Week ending ${NOW().toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/New_York" })}`,
        body: sections.join(""), cta: { label: `Open ${b.app}`, url: b.site }, footerNote: repLine(b, u) }),
    });
  }
  return mails;
}


// Customer hears back when their request is released or declined
async function buildReplyMails(ref: string): Promise<Mail[]> {
  const [group, status] = [ref.slice(0, ref.lastIndexOf(":")), ref.slice(ref.lastIndexOf(":") + 1)];
  const lines = await db(`release_requests?request_group=eq.${enc(group)}&select=*`);
  if (!lines.length) return [];
  const r0 = lines[0];
  const [job] = await db(`jobs?id=eq.${enc(r0.job_id)}&select=*`);
  const b = brandOf(job);
  const login: U | undefined = r0.requested_by ? (await db(`users?id=eq.${enc(r0.requested_by)}&select=id,username,email,notify_pref,rep_name,rep_phone,rep_email`))[0] : undefined;
  if (login?.notify_pref === "off") return [];
  const to = uniqEmails([r0.requester_email, login?.email]);
  if (!to.length) return [];
  const released = status === "released";
  const mine = lines.filter((l: any) => l.status === status);
  const what = r0.release_name ? r0.release_name : "Your release request";
  const heading = released ? `${what} was released` : `${what} was declined`;
  const hello = r0.requester_name ? `Hi ${esc(String(r0.requester_name).split(" ")[0])},` : "Hello,";
  const units = mine.reduce((s: number, l: any) => s + (parseInt(l.qty) || 0), 0);
  const body = `<div>${hello}</div>
    <div style="margin-top:8px">${released
      ? `${b.co} released the material you requested${r0.needed_by ? `, needed on site by <b>${fmtDate(r0.needed_by)}</b>` : ""}.`
      : `${b.co} couldn't fill this request as submitted.`}</div>
    ${!released && r0.staff_note ? `<div style="margin-top:12px;padding:10px 12px;background:#fff7d6;border-left:3px solid ${b.gold};border-radius:6px"><b>Note from ${b === BRANDS.vpes ? "VPES" : b.co}:</b> ${esc(r0.staff_note)}</div>` : ""}
    ${itemTable(mine.map((l: any) => [esc(l.item_id), n(l.qty)]), ["Item", "Qty"])}
    <div style="font-size:12px;color:#8c8b8b;margin-top:6px">${mine.length} item${mine.length === 1 ? "" : "s"} · ${n(units)} units${r0.handled_by_username ? ` · handled by ${esc(r0.handled_by_username)}` : ""}</div>
    ${!released ? `<div style="margin-top:14px">Reply to this email or call your rep to sort out next steps.</div>` : ""}`;
  return [{
    from: b.from, to, subject: `${job?.name ?? "Your job"}: ${heading}`,
    reply_to: validEmail(login?.rep_email) ? login!.rep_email : undefined,
    html: layout(b, { preheader: released ? `Released: ${mine.length} item(s) on ${job?.name ?? ""}` : `Declined: ${r0.staff_note ?? "see details"}`,
      heading, sub: `${esc(job?.name ?? r0.job_id)}${job?.customer ? ` · ${esc(job.customer)}` : ""}`, body,
      cta: { label: `View in ${b.app}`, url: `${b.site}/?job=${enc(r0.job_id)}` }, footerNote: repLine(b, login) }),
  }];
}

// ── Handlers ──
async function runOutbox() {
  const cutoff = new Date(NOW().getTime() - 45000).toISOString();
  const rows = await db(`notify_outbox?sent_at=is.null&created_at=lt.${enc(cutoff)}&order=id.asc&limit=1000`);
  const groups = new Map<string, any[]>();
  for (const r of rows) { const k = `${r.kind}|${r.job_id}|${r.ref}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
  const report: string[] = [];
  const toldByJob = new Map<string, Set<string>>();      // job → emails that just got a "request released" reply
  const order = (k: string) => (k.startsWith("request_reply|") ? 0 : 1);
  for (const [k, list] of [...groups].sort((a, b) => order(a[0]) - order(b[0]))) {
    const [kind, jobId] = k.split("|");
    let result: string, done = true;
    const attempts = Math.max(...list.map((r) => r.attempts ?? 0)) + 1;
    try {
      let mails: Mail[];
      if (kind === "request") mails = await buildRequestMails(list[0].ref);
      else if (kind === "request_reply") {
        mails = await buildReplyMails(list[0].ref);
        if (list[0].ref.endsWith(":released")) {
          const s = toldByJob.get(jobId) ?? new Set<string>();
          mails.forEach((m) => m.to.forEach((e) => s.add(e.toLowerCase())));
          toldByJob.set(jobId, s);
        }
      } else mails = await buildReleaseMails(jobId, list.map((r) => r.row_id), kind === "release_status", toldByJob.get(jobId));
      result = mails.length ? await sendAll(mails) : "no recipients";
    } catch (e) {
      result = `error (try ${attempts}): ${(e as Error).message}`.slice(0, 500);
      done = attempts >= 5; // retry on the next runs, give up after 5 tries
    }
    await db(`notify_outbox?id=in.${enc(inList(list.map((r) => r.id)))}`, { method: "PATCH",
      body: JSON.stringify({ sent_at: done ? NOW().toISOString() : null, result, attempts }) });
    report.push(`${k}: ${result}`);
  }
  return report;
}

Deno.serve(async (req) => {
  try {
    const [cfg] = await db(`notify_config?key=eq.secret&select=value`);
    if (!cfg || req.headers.get("x-notify-secret") !== cfg.value) return new Response("forbidden", { status: 403 });
    const body = await req.json().catch(() => ({}));
    let out: unknown;
    if (body.mode === "outbox") out = await runOutbox();
    else if (body.mode === "weekly") { const m = await buildWeekly(); out = m.length ? await sendAll(m) : "nothing to send"; }
    else if (body.mode === "test") {
      if (!validEmail(body.to)) return new Response("bad address", { status: 400 });
      const b = brandOf(body);
      out = await sendAll([{ from: b.from, to: [body.to], subject: `${b.app} test email`, html: layout(b, { preheader: "Email notifications are working", heading: "Email notifications are working", body: `This is a test from ${b.app}. Release updates, request alerts and the Friday summary will look like this.`, cta: { label: `Open ${b.app}`, url: b.site } }) }]);
    } else return new Response("unknown mode", { status: 400 });
    return new Response(JSON.stringify({ ok: true, out }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
