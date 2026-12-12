const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

test('password reset requires the allowlisted account and an active admin profile', async () => {
  const helper = await import(pathToFileURL(path.join(__dirname, '../supabase/functions/internal-admin-auth.ts')));
  assert.equal(helper.isActiveInternalAdmin({role:'admin',status:'Ativo'}), true);
  for (const profile of [
    {role:'admin',status:'Inativo'},
    {role:'driver',status:'Ativo'},
    {role:'admin'},
    null,
    undefined
  ]) assert.equal(helper.isActiveInternalAdmin(profile), false);

  const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/admin-reset-driver-password/index.ts'), 'utf8');
  const profileCheck = source.indexOf('.from("profiles")');
  const bodyRead = source.indexOf('await req.json()');
  assert.ok(profileCheck > 0 && profileCheck < bodyRead, 'authorization must happen before reading reset parameters');
  assert.match(source, /isActiveInternalAdmin\(callerProfile\)/);
  assert.match(source, /adminEmails\.has\(caller\.email\.toLowerCase\(\)\)/);
  assert.match(source, /if \(driverUpdateError\) return uncertain\(\)/, 'uncertain writes must not delete a potentially linked profile');
  assert.match(source, /\.is\("profile_id",null\)/, 'conditional link protects an existing association');
});
