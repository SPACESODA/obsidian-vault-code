import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { readFileSync, readdirSync } from 'node:fs';
const names={en:'en','en-gb':'enGb','zh-tw':'zhTw','zh-cn':'zhCn',ja:'ja',ko:'ko',es:'es',pt:'pt','pt-br':'ptBr',fr:'fr',it:'it',de:'de',pl:'pl',ru:'ru'};
const imports=Object.entries(names).map(([path,name])=>`import { ${name} } from './src/i18n/locales/${path}';`).join('\n');
const exports = 'export { SUPPORTED_LANGUAGES, getActiveLanguage, setLanguage, t } from "./src/i18n"; export { setHostLanguage } from "obsidian";';
const compiled=await build({
  stdin:{contents:imports+'\n'+exports+'\nexport const translations={'+Object.entries(names).map(([path,name])=>JSON.stringify(path)+':'+name).join(',')+'};',resolveDir:process.cwd(),sourcefile:'preview-translations-entry.ts'},
  bundle:true,write:false,platform:'node',format:'cjs',
  plugins:[{name:'obsidian-language',setup(builder){
    builder.onResolve({filter:/^obsidian$/},()=>({path:'obsidian',namespace:'language-stub'}));
    builder.onLoad({filter:/.*/,namespace:'language-stub'},()=>({contents:`
      let language = 'en';
      export function setHostLanguage(value) { language = value; }
      export const getLanguage = () => language;
      export const requireApiVersion = () => true;
    `}));
  }}],
});
const mod={exports:{}};
new Function('module','exports','require',compiled.outputFiles[0].text)(mod,mod.exports,createRequire(import.meta.url));
const {translations,SUPPORTED_LANGUAGES,getActiveLanguage,setLanguage,setHostLanguage,t}=mod.exports;
test('every supported language has all preview strings with matching placeholders',()=>{
  const keys=Object.keys(translations.en).filter(key=>key.startsWith('preview'));
  assert.equal(keys.length,45);
  assert.deepEqual(Object.keys(translations).sort(),Object.keys(SUPPORTED_LANGUAGES).filter(code=>code!=='auto').sort());
  for(const [language,strings] of Object.entries(translations))for(const key of keys){
    assert.equal(typeof strings[key],'string',`${language}: ${key}`);assert.ok(strings[key].trim(),`${language}: ${key}`);
    assert.deepEqual((strings[key].match(/\{\d+\}/g)||[]).sort(),(translations.en[key].match(/\{\d+\}/g)||[]).sort(),`${language}: ${key}`);
  }
});
test('boolean and numeric validation translations retain the required source literals',()=>{
  for(const strings of Object.values(translations)){
    assert.ok(strings.previewBoolean.includes('true'));assert.ok(strings.previewBoolean.includes('false'));
    assert.ok(strings.previewNumber.includes('0.5'));
    assert.ok(strings.previewCsvBreak.includes('LF'));assert.ok(strings.previewCsvBreak.includes('CRLF'));
  }
});

test('manual and automatic language selection keep English and Portuguese regional variants distinct', () => {
  const cases = [
    ['en-GB', 'en-gb', 'kanbanColorCardTitles', 'Colour card titles'],
    ['en-US', 'en', 'kanbanColorCardTitles', 'Color card titles'],
    ['pt', 'pt', 'saveChanges', 'Guardar'],
    ['pt-PT', 'pt', 'saveChanges', 'Guardar'],
    ['pt-BR', 'pt-br', 'saveChanges', 'Salvar'],
    ['pt_BR', 'pt-br', 'saveChanges', 'Salvar'],
    ['pl-PL', 'pl', 'saveChanges', 'Zapisz'],
  ];
  for (const [code, locale, key, label] of cases) {
    setLanguage(code);
    assert.equal(getActiveLanguage(), locale);
    assert.equal(t(key), label);
    setHostLanguage(code);
    setLanguage('auto');
    assert.equal(getActiveLanguage(), locale);
    assert.equal(t(key), label);
  }
});

test('all UI translations have matching keys, placeholders and nonempty values',()=>{
  const keys=Object.keys(translations.en).sort();
  for(const [language,strings] of Object.entries(translations)) {
    assert.deepEqual(Object.keys(strings).sort(),keys,language);
    for(const key of keys) {
      assert.ok(typeof strings[key]==='string'&&strings[key].trim(),`${language}: ${key}`);
      assert.deepEqual((strings[key].match(/\{\d+\}/g)||[]).sort(),(translations.en[key].match(/\{\d+\}/g)||[]).sort(),`${language}: ${key}`);
    }
  }
});

test('translation keys remain referenced by plugin code',()=>{
  const source=readdirSync('src',{recursive:true})
    .filter(file=>file.endsWith('.ts')&&!file.startsWith('i18n/'))
    .map(file=>readFileSync('src/'+file,'utf8')).join('\n');
  for(const key of Object.keys(translations.en)) {
    assert.ok(source.includes('"'+key+'"')||source.includes("'"+key+"'"),`Unused translation: ${key}`);
  }
});
