// Lernheld – Kontenverwaltung für Eltern (läuft serverseitig mit Service-Rolle).
// Aktionen: create_child, reset_child_password, create_parent.
// Kinderkonten brauchen keine E-Mail: intern wird eine nicht zustellbare Adresse
// <benutzername>@<CHILD_EMAIL_DOMAIN> verwendet (reservierte Domain .invalid).
import { createClient } from "@supabase/supabase-js";

const CHILD_EMAIL_DOMAIN = Deno.env.get("CHILD_EMAIL_DOMAIN") ?? "kinder.lernheld.invalid";
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "*").split(",").map((s) => s.trim());

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const allow = ALLOWED_ORIGINS.includes("*") ? "*" : (ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });
}

const USERNAME_RE = /^[a-z0-9._-]{3,24}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { error: "Methode nicht erlaubt." });

  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
  if (!serviceKey) return json(req, 500, { error: "Server nicht konfiguriert." });
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  // Aufrufer prüfen: gültige Sitzung + Elternrolle (in der Datenbank geprüft)
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(req, 401, { error: "Nicht angemeldet." });
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) return json(req, 401, { error: "Sitzung ungültig. Bitte neu anmelden." });
  const caller = userData.user.id;

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(req, 400, { error: "Ungültige Anfrage." }); }
  const action = String(body.action ?? "");

  try {
    if (action === "create_child") {
      const username = String(body.username ?? "").trim().toLowerCase();
      const name = String(body.display_name ?? "").trim();
      const password = String(body.password ?? "");
      if (!USERNAME_RE.test(username)) return json(req, 400, { error: "Benutzername: 3–24 Zeichen, nur a–z, 0–9, Punkt, Bindestrich, Unterstrich." });
      if (!name) return json(req, 400, { error: "Bitte einen Namen angeben." });
      if (password.length < 8) return json(req, 400, { error: "Passwort: mindestens 8 Zeichen." });
      const chk = await admin.rpc("admin_assert_parent", { p_parent: caller, p_child: null });
      if (chk.error) return json(req, 403, { error: chk.error.message });
      const created = await admin.auth.admin.createUser({
        email: `${username}@${CHILD_EMAIL_DOMAIN}`, password, email_confirm: true,
        user_metadata: { lernheld_role: "child" },
      });
      if (created.error || !created.data.user) {
        const msg = /already|registered|exists/i.test(created.error?.message ?? "") ? "Dieser Benutzername ist schon vergeben." : (created.error?.message ?? "Fehler");
        return json(req, 400, { error: msg });
      }
      const reg = await admin.rpc("admin_register_member", {
        p_parent: caller, p_user: created.data.user.id, p_role: "child", p_display_name: name, p_username: username,
      });
      if (reg.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        return json(req, 400, { error: reg.error.message });
      }
      return json(req, 200, { ok: true, user_id: created.data.user.id, username });
    }

    if (action === "reset_child_password") {
      const child = String(body.child_id ?? "");
      const password = String(body.password ?? "");
      if (password.length < 8) return json(req, 400, { error: "Passwort: mindestens 8 Zeichen." });
      const chk = await admin.rpc("admin_assert_parent", { p_parent: caller, p_child: child });
      if (chk.error) return json(req, 403, { error: chk.error.message });
      const upd = await admin.auth.admin.updateUserById(child, { password });
      if (upd.error) return json(req, 400, { error: upd.error.message });
      return json(req, 200, { ok: true });
    }

    if (action === "create_parent") {
      const email = String(body.email ?? "").trim().toLowerCase();
      const name = String(body.display_name ?? "").trim();
      const password = String(body.password ?? "");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(req, 400, { error: "Bitte eine gültige E-Mail-Adresse angeben." });
      if (password.length < 8) return json(req, 400, { error: "Passwort: mindestens 8 Zeichen." });
      const chk = await admin.rpc("admin_assert_parent", { p_parent: caller, p_child: null });
      if (chk.error) return json(req, 403, { error: chk.error.message });
      const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (created.error || !created.data.user) return json(req, 400, { error: created.error?.message ?? "Fehler" });
      const reg = await admin.rpc("admin_register_member", {
        p_parent: caller, p_user: created.data.user.id, p_role: "parent", p_display_name: name || email, p_username: null,
      });
      if (reg.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        return json(req, 400, { error: reg.error.message });
      }
      return json(req, 200, { ok: true, user_id: created.data.user.id });
    }

    return json(req, 400, { error: "Unbekannte Aktion." });
  } catch (e) {
    console.error(e);
    return json(req, 500, { error: "Unerwarteter Serverfehler." });
  }
});
