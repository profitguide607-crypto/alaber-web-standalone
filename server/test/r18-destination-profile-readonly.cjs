// Pure DTO/projection checks. No database, server, accounts, proofs or journals.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const source = path.resolve(__dirname, '../src/accounting/payment-destination-profile.ts');
const compiled = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators:true, emitDecoratorMetadata:true},
}).outputText;
const loaded = new Module(source, module);loaded.filename = source;loaded.paths = Module._nodeModulePaths(path.dirname(source));loaded._compile(compiled, source);
const {validateDestinationProfile, publicDestinationProfile} = loaded.exports;
const input={displayName:'Bank fixture', publicAccount:'TEST-ONLY-0001', accountHolder:'Fixture', instructions:'fixture only',
  iconUrl:'',appUrl:'',storeUrl:'',showProvider:true,showAccount:false,showInstructions:true,referenceLabel:'Reference',revision:0,
  ledgerAccountId:'must-not-pass',status:'paid',balance_minor:999};
const validated=validateDestinationProfile(input);
assert.equal(validated.ledgerAccountId,undefined);assert.equal(validated.status,undefined);assert.equal(validated.balance_minor,undefined);
assert.equal(publicDestinationProfile(validated).public_account,'');assert.equal(publicDestinationProfile(validated).account_holder,'');
assert.equal(publicDestinationProfile({...validated,showAccount:true}).public_account,'TEST-ONLY-0001');
assert.equal(publicDestinationProfile({...validated,showProvider:false}).destination_name,'');
for(const iconUrl of ['http://storage.invalid/a','data:image/png;base64,AA==','https://secret:pass@storage.invalid/a']) assert.throws(()=>validateDestinationProfile({...input,iconUrl}));
assert.throws(()=>validateDestinationProfile({...input,showAccount:true,publicAccount:''}));
assert.throws(()=>validateDestinationProfile({...input,referenceLabel:' '}));
console.log(JSON.stringify({scope:'pure_readonly_validation_and_projection',assertions:12,database_opened:false,financial_writes:0,passed:true}));
