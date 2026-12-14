/** Create the first admin when the hub runs where no browser is "local" (a container or server).
 *  docker compose exec -e ADMIN_PASSWORD='…' hub npx tsx apps/server/scripts/create-admin.ts you@company.com "Your Name"
 *  The password comes from the ADMIN_PASSWORD environment variable so it never lands in shell history or process lists. */
import { audit, hashPassword, newId, normEmail, now, passwordProblem, saveUsers, users, validEmail } from "../src/auth/store";

const [emailArg, ...nameParts] = process.argv.slice(2);
const email = normEmail(emailArg), name = nameParts.join(" ").trim(), pw = process.env.ADMIN_PASSWORD ?? "";
const fail = (m: string) => { console.error(m); process.exit(1); };
if (!validEmail(email) || name.length < 2) fail('Usage: ADMIN_PASSWORD=… create-admin.ts <email> "<Full name>"');
const prob = passwordProblem(pw); if (prob) fail(prob);
const all = users();
if (all.some((u) => u.email === email)) fail("An account with that email already exists.");
all.push({ id: newId(), email, name, role: "admin", pass: await hashPassword(pw), created_at: now(), created_by: "create-admin script" });
saveUsers(all); audit(email, "account.admin_created_by_script", {});
console.log(`Admin ${email} created. Sign in at the hub's address.`);
