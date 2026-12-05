// Legt auf der LOKALEN Instanz eine Testfamilie an und schreibt die Testzugänge nach .local/demo-accounts.json
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const s = JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
if (!/127\.0\.0\.1|localhost/.test(s.API_URL)) throw new Error('Nur für die lokale Instanz!');
const c = createClient(s.API_URL, s.ANON_KEY, { auth: { persistSession: false } });
const tag = Date.now().toString(36);
const parent = { email: `eltern-${tag}@example.com`, password: 'Test-' + randomBytes(6).toString('hex') };
const child = { username: `kind${tag}`.slice(0, 24), password: 'Kind-' + randomBytes(6).toString('hex') };
let r = await c.auth.signUp(parent); if (r.error) throw r.error;
r = await c.rpc('create_family', { p_family_name: 'Testfamilie', p_display_name: 'Mama' }); if (r.error) throw r.error;
r = await c.functions.invoke('family-admin', { body: { action: 'create_child', display_name: 'Max', ...child } }); if (r.error) throw r.error;
mkdirSync('.local', { recursive: true });
writeFileSync('.local/demo-accounts.json', JSON.stringify({ parent, child }, null, 2));
console.log('Testzugänge in .local/demo-accounts.json');
