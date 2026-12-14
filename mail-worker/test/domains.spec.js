import { env, createExecutionContext, waitOnExecutionContext, fetchMock } from 'cloudflare:test';
import { expect, it, afterEach } from 'vitest';
import worker from '../src/index.js';
import domains from '../src/service/domain-service.js';
import kvConst from '../src/const/kv-const.js';
import dailySendQuota from '../src/service/daily-send-quota.js';

const password = 'LocalDomainPreview24';
async function api(path, token, body, method = body ? 'PUT' : 'GET', bindings = env, host = 'test') {
  const response = await worker.fetch(new Request('http://' + host + '/api/' + path, {
    method, headers: { 'content-type':'application/json', 'accept-language':'en', ...(token ? { authorization: token } : {}) }, body: body && JSON.stringify(body),
  }), bindings, createExecutionContext());
  return response.json();
}
async function setup() {
  expect(await (await worker.fetch(new Request('http://test/api/init/' + env.jwt_secret), env, createExecutionContext())).text()).toBe('success');
  expect((await api('register', null, {email:'admin@notify.test', password}, 'POST')).code).toBe(200);
  return (await api('login', null, {email:'admin@notify.test', password}, 'POST')).data.token;
}
const config = (name, providerId, extra = {}) => ({ name, mode: 'resend', providerId, receiveEnabled:true, isDefault:false, dailyLimit:100, ...extra });
async function provider(token, name, key, limit = 100) {
  const result = await api('setting/sendingAccounts/save',token,{name,apiKey:key,dailyLimit:limit});
  expect(result.code).toBe(200); return result.data.id;
}
async function add(token, email) {
  const result = await api('account/add',token,{email},'POST'); expect(result.code).toBe(200); return result.data.accountId;
}
afterEach(()=>fetchMock.deactivate());

it('offers a host-specific admin login alias that keeps the original identity and password', async () => {
  const originalToken = await setup();
  const aliasEmail = 'admin@second.test';
  const host = 'mail.second.test';
  const bindings = { ...env, ADMIN_LOGIN_ALIAS: aliasEmail, ADMIN_LOGIN_ALIAS_HOST: host };
  const login = (email, pwd, hostname = host) => api('login', null, { email, password: pwd }, 'POST', bindings, hostname);
  const config = await api('setting/websiteConfig', null, null, 'GET', bindings, host);
  expect(config.data.loginDomainList).toEqual(['@second.test', '@notify.test']);
  expect(config.data.domainList).toEqual(['@notify.test']);
  expect((await api('setting/websiteConfig', null, null, 'GET', bindings)).data.loginDomainList).toBeUndefined();
  expect((await login(aliasEmail, password, 'other.test')).code).not.toBe(200);
  expect((await login(aliasEmail, 'WrongPassword')).code).not.toBe(200);
  expect((await login('unknown@second.test', password)).code).not.toBe(200);
  const aliasToken = (await login(aliasEmail, password)).data.token;
  const original = await api('my/loginUserInfo', originalToken);
  const aliasUser = await api('my/loginUserInfo', aliasToken, null, 'GET', bindings, host);
  expect(aliasUser.data).toMatchObject({ userId: original.data.userId, email: 'admin@notify.test', permKeys: ['*'] });
  expect((await login('admin@notify.test', password, 'other.test')).code).toBe(200);

  expect((await api('register', null, { email: 'reader@notify.test', password }, 'POST')).code).toBe(200);
  const readerId = await env.db.prepare('SELECT user_id FROM user WHERE email = ?').bind('reader@notify.test').first('user_id');
  await env.db.prepare('INSERT INTO account (email, user_id) VALUES (?, ?)').bind(aliasEmail, readerId).run();
  expect((await login(aliasEmail, password)).code).not.toBe(200);
});

it('migrates legacy domains and shared keys once without exposing credentials or resetting configuration', async()=> {
  await setup();
  await env.db.batch(['DROP TABLE mail_domain','DROP TABLE sending_account','DROP TABLE domain_send_quota'].map(sql=>env.db.prepare(sql)));
  const setting = await env.kv.get(kvConst.SETTING,{type:'json'});
  setting.resendTokens = {'notify.test':'re_legacy_test_key','other.test':'re_legacy_test_key'};
  await env.kv.put(kvConst.SETTING,JSON.stringify(setting));
  const bindings = {...env,domain:['notify.test','other.test']};
  const results = await Promise.all([domains.list(bindings),domains.list(bindings)]);
  expect(results[0].domains).toHaveLength(2);
  expect(results[0].providers).toHaveLength(1);
  expect(JSON.stringify(results)).not.toContain('re_legacy_test_key');
  await domains.saveDomain(bindings,config('other.test',results[0].providers[0].id,{dailyLimit:7,isDefault:true}));
  expect((await domains.list(bindings)).domains[0]).toMatchObject({name:'other.test',dailyLimit:7});
  expect(await env.db.prepare('SELECT COUNT(*) AS n FROM user').first('n')).toBe(1);
});

it('protects management, validates fields and retains keys when editing',async()=>{
  const token=await setup();
  expect((await api('setting/domains')).code).toBe(401);
  expect((await api('register',null,{email:'reader@notify.test',password},'POST')).code).toBe(200);
  const reader=(await api('login',null,{email:'reader@notify.test',password},'POST')).data.token;
  expect((await api('setting/domains',reader)).code).toBe(403);
  expect((await api('setting/sendingAccounts/save',reader,{name:'bad',apiKey:'re_example_key',dailyLimit:1})).code).toBe(403);
  const id=await provider(token,'Account A','re_account_a_test');
  expect((await api('setting/domains/save',token,config('https://bad.test',id))).code).toBe(400);
  expect((await api('setting/domains/save',token,config('other.test','missing'))).code).toBe(400);
  expect((await api('setting/sendingAccounts/save',token,{id,name:'Renamed',dailyLimit:3})).code).toBe(200);
  expect((await api('setting/domains/save',token,config('other.test',id))).code).toBe(200);
  expect((await domains.sender(env,'other.test')).resendToken).toBe('re_account_a_test');
  expect(JSON.stringify(await api('setting/domains',token))).not.toContain('re_account_a_test');
  expect((await api('setting/websiteConfig')).data.domainList).toContain('@other.test');
});

it('enforces shared provider quota atomically across domains, releases failures and resets at UTC day boundaries',async()=>{
  const token=await setup(),id=await provider(token,'Shared','re_shared_test_key',2);
  for(const name of ['one.test','two.test']) await domains.saveDomain(env,config(name,id));
  const senders=await Promise.all(['one.test','two.test'].map(n=>domains.sender(env,n)));
  const attempts=await Promise.allSettled(senders.map(s=>domains.reserve(env,s,2,true)));
  expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  let state=await domains.list(env);
  expect(state.providers[0].reserved).toBe(2);
  expect(state.domains.reduce((sum,d)=>sum+d.reserved,0)).toBe(2);
  const reservation=attempts.find(r=>r.status==='fulfilled').value;
  await domains.settle(env,reservation,1);
  const next=await domains.reserve(env,senders[1],1,true); await domains.settle(env,next,1);
  expect((await domains.list(env)).providers[0]).toMatchObject({sent:2,reserved:0});
  await expect(domains.reserve(env,senders[0],1,true)).rejects.toThrow('quota');
  await env.db.prepare("UPDATE domain_send_quota SET usage_day=DATE('now','-1 day')").run();
  expect((await domains.list(env)).providers[0].sent).toBe(0);
  await domains.settle(env,await domains.reserve(env,senders[0],2,true),2);
  expect((await domains.list(env)).providers[0].sent).toBe(2);
});

it('selects Resend per sender domain even with a Cloudflare binding and counts accepted recipients only',async()=>{
  const token=await setup();
  fetchMock.activate();fetchMock.disableNetConnect();
  let failed=false;
  for(const [name,key] of [['one.test','re_account_one_test'],['two.test','re_account_two_test']]) {
    const id=await provider(token,name,key);
    await domains.saveDomain(env,config(name,id));
    const accountId=await add(token,'team@'+name);
    fetchMock.get('https://api.resend.com').intercept({path:'/emails',method:'POST',headers:{authorization:'Bearer '+key},body:raw=>JSON.parse(raw).from.includes('team@'+name)})
      .reply(failed?400:200,JSON.stringify(failed?{message:'Mock rejection',name:'validation_error'}:{id:crypto.randomUUID()}));
    const result=await api('email/send',token,{accountId,subject:'Domain send test',text:'Test',content:'<p>Test</p>',receiveEmail:['recipient@example.test']},'POST',{...env,email:{send(){throw new Error('Wrong provider')}}});
    expect(result.code===200).toBe(!failed);
    expect((await domains.list(env)).domains.find(d=>d.name===name)).toMatchObject({sent:failed?0:1,reserved:0});
    failed=true;
  }
  fetchMock.assertNoPendingInterceptors();
});

it('routes mail for two domains through one Worker and rejects disabled or unknown domains',async()=>{
  const token=await setup();
  await domains.saveDomain(env,config('second.test',null,{mode:'off'}));
  const secondId=await add(token,'team@second.test');
  for(const to of ['admin@notify.test','team@second.test']) {
    let rejection;const ctx=createExecutionContext();
    const raw=new Response(`From: sender@example.test\r\nTo: ${to}\r\nSubject: Multi domain inbound\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBody`).body;
    await worker.email({from:'sender@example.test',to,raw,setReject:message=>{rejection=message}},env,ctx);await waitOnExecutionContext(ctx);
    expect(rejection).toBeUndefined();
  }
  expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email WHERE account_id=?').bind(secondId).first('n')).toBe(1);
  await domains.saveDomain(env,config('second.test',null,{mode:'off',receiveEnabled:false}));
  for(const to of ['team@second.test','team@unknown.test']) {
    let rejection;await worker.email({to,raw:new Response('test').body,setReject:message=>{rejection=message}},env,createExecutionContext());
    expect(rejection).toContain('disabled');
  }
});

it('collects unmatched mail only for the opted-in admin domain and retains the envelope address', async () => {
  expect(worker.email.length).toBe(3); // Cloudflare dispatches the email event with exactly three arguments.
  const token = await setup();
  const bindings = { ...env, CATCH_ALL_TO_ADMIN: true };
  const adminId = await env.db.prepare("SELECT account_id FROM account WHERE email='admin@notify.test'").first('account_id');
  const salesId = await add(token, 'sales@notify.test');
  await domains.saveDomain(env, config('second.test', null, { mode: 'off' }));
  expect((await api('setting/set', token, { noRecipient: 0 })).code).toBe(200);
  async function deliver(to, target = bindings) {
    let rejection;
    const ctx = createExecutionContext();
    const raw = new Response('From: sender@example.test\r\nTo: undisclosed@example.test\r\nSubject: Alias test\r\n\r\nBody').body;
    await worker.email({ from: 'sender@example.test', to, raw, setReject: reason => { rejection = reason } }, target, ctx);
    await waitOnExecutionContext(ctx);
    return rejection;
  }
  const received = to => env.db.prepare('SELECT account_id, status FROM email WHERE type=0 AND to_email=?').bind(to).first();
  for (const [to, accountId, target] of [
    ['orders@notify.test', adminId, bindings],
    ['receipts+store@notify.test', adminId, bindings],
    ['sales@notify.test', salesId, bindings],
    ['sales+promo@notify.test', salesId, bindings],
    ['orders@second.test', 0, bindings],
    ['unassigned@notify.test', 0, env],
  ]) {
    expect(await deliver(to, target)).toBeUndefined();
    expect(await received(to)).toEqual({ account_id: accountId, status: accountId ? 0 : 7 });
  }
  const message = { accountId: adminId, subject: 'Internal aliases', text: 'Test', content: '<p>Test</p>',
    receiveEmail: ['one@notify.test', 'two@notify.test'] };
  expect((await api('email/send', token, message, 'POST', bindings)).code).toBe(200);
  for (const to of message.receiveEmail) {
    expect(await received(to)).toEqual({ account_id: adminId, status: 0 });
  }
  expect((await api('setting/set', token, { noRecipient: 1 })).code).toBe(200);
  expect(await deliver('closed@notify.test')).toBe('Recipient not found');
});

it('counts cross-domain internal mail without charging Resend and releases global reservations on domain limits',async()=>{
  const token=await setup(), id=await provider(token,'Internal test','re_internal_test_key');
  await domains.saveDomain(env,config('notify.test',id,{dailyLimit:1}));
  await domains.saveDomain(env,config('second.test',null,{mode:'off'}));
  const secondId=await add(token,'team@second.test');
  const accountId=await env.db.prepare('SELECT account_id FROM account WHERE email=?').bind('admin@notify.test').first('account_id');
  const message={accountId,subject:'Internal domain test',text:'Test',content:'<p>Test</p>',receiveEmail:['team@second.test']};
  expect((await api('email/send',token,message,'POST')).code).toBe(200);
  expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email WHERE account_id=?').bind(secondId).first('n')).toBe(1);
  let state=await domains.list(env);
  expect(state.domains.find(d=>d.name==='notify.test')).toMatchObject({sent:1,reserved:0});
  expect(state.providers[0]).toMatchObject({sent:0,reserved:0});
  expect((await api('email/send',token,message,'POST')).code).toBe(403);
  expect(await dailySendQuota.get(env)).toMatchObject({daySendTotal:1});
  expect(await env.db.prepare('SELECT reserved FROM daily_send_quota').first('reserved')).toBe(0);
  await domains.saveDomain(env,config('notify.test',id,{dailyLimit:5}));
  await domains.saveDomain(env,config('second.test',null,{mode:'off',receiveEnabled:false}));
  expect((await api('email/send',token,message,'POST')).code).toBe(403);
  expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email WHERE account_id=?').bind(secondId).first('n')).toBe(1);
  await expect(domains.saveDomain(env,null)).rejects.toThrow('Invalid domain');
  await expect(domains.saveProvider(env,null)).rejects.toThrow('Invalid sending account');
});
