import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import { isIP } from 'node:net';
import type { AccountViewer } from '../shared/accounts.ts';
import type { createApplication } from './app.ts';
import { AccountRegistry, alertCredentialPrefix, memberSessionMs } from './accounts.ts';
import { alertEventPrefix, allowsAlertRequest } from './alert-scope.ts';
import { AppError } from './domain.ts';

export const workspaceHeader = 'x-finance-workspace';
const sessionName = 'observer_session';
type BusinessService = ReturnType<typeof createApplication>;
const membersByRequest = new WeakMap<Request,string>();
const integrationsByRequest = new WeakMap<Request,{workspaceId:string;prefix:string}>();
export const isWorkspaceRequest = (req:Request,id:string) => membersByRequest.get(req)===id;
export function workspaceAlertPrefix(req:Request, workspaceId:string) {
  const scope=integrationsByRequest.get(req);
  return scope?.workspaceId===workspaceId ? scope.prefix : undefined;
}

export function authenticationAddress(req:Request) {
  const address=req.socket.remoteAddress||'unknown';
  const proxy=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
  const forwarded=proxy && req.get('X-Real-IP');
  return forwarded && isIP(forwarded) ? forwarded : address;
}

function cookie(req: Request) {
  return req.headers.cookie?.split(';').map(value=>value.trim()).find(value=>value.startsWith(sessionName+'='))?.slice(sessionName.length+1);
}

/** Request identity is held by the gateway, never accepted from the workspace header. */
export function createAccountGateway(options: {
  registry: AccountRegistry;
  owner: BusinessService;
  member: (id:string) => BusinessService;
}) {
  const {registry,owner,member}=options;
  const app=express();
  app.disable('x-powered-by');
  const json=express.json({limit:'12kb'});
  const loginAttempts = new Map<string,{count:number;until:number}>();

  function viewer(req: Request): AccountViewer|undefined {
    if(req.headers.authorization)return owner.authenticatedBearer(req)?registry.ownerViewer():undefined;
    const account=registry.viewer(cookie(req));
    if(account)return account;
    if(owner.authenticated(req))return registry.ownerViewer();
  }

  function requireViewer(req: Request, role?: 'owner') {
    const account=viewer(req);
    if (!account) throw new AppError('请登录后继续',401,'UNAUTHORIZED');
    checkWorkspace(req,account,false);
    if (role && account.role!==role) throw new AppError('该操作仅限管理员',403,'ACCOUNT_ROLE');
    return account;
  }

  function checkWorkspace(req: Request, account: AccountViewer, discovery: boolean) {
    const expected=req.get(workspaceHeader);
    if (expected ? expected!==account.id : account.role==='member' && !discovery) {
      throw new AppError('登录账号已变化，请重新打开工作区。',409,'WORKSPACE_CHANGED');
    }
  }

  function reserveAttempt(req: Request) {
    const now=registry.now().getTime();
    const key=authenticationAddress(req);
    for(const [entry,bucket] of loginAttempts) if(bucket.until<=now) loginAttempts.delete(entry);
    const bucket=loginAttempts.get(key) ?? {count:0,until:now+60_000};
    if (bucket.count>=12 || (!loginAttempts.has(key)&&loginAttempts.size>=2048)) throw new AppError('尝试过于频繁，请稍后再试。',429,'AUTH_RATE_LIMIT');
    bucket.count++;
    loginAttempts.set(key,bucket);
  }

  function establish(req: Request, res: Response, session: string) {
    const previous=cookie(req);
    registry.revokeSession(previous);
    owner.revokeBrowserSession(previous);
    res.cookie(sessionName,session,{httpOnly:true,sameSite:'strict',secure:req.secure||req.get('x-forwarded-proto')==='https',maxAge:memberSessionMs,path:'/api'});
    res.json({ok:true});
  }

  app.use('/api/v1',(req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && req.get('Origin')) {
      try {if(new URL(req.get('Origin')!).host!==req.get('Host'))throw new Error();}
      catch {return next(new AppError('跨站请求被拒绝',403,'ORIGIN'));}
    }
    next();
  });

  app.use((req,res,next)=>{
    const base=/^\/api\/v1(?=\/)/i.exec(req.path);
    const token=/^Bearer (.+)$/i.exec(req.get('Authorization')??'')?.[1];
    if(!base || !token?.startsWith(alertCredentialPrefix) || owner.authenticatedBearer(req) || owner.legacyAlertBearer(req))return next();
    const integration=registry.resolveIntegration(token);
    if(!integration)throw new AppError('提醒令牌无效或已撤销。',401,'UNAUTHORIZED');
    const expected=req.get(workspaceHeader);
    const prefix=alertEventPrefix(integration.id);
    if((expected&&expected!==integration.workspaceId)||!allowsAlertRequest(req.method,req.path.slice(base[0].length),prefix)){
      throw new AppError('此令牌仅用于提交提醒及查询本令牌的投递结果。',403,'TOKEN_SCOPE');
    }
    integrationsByRequest.set(req,{workspaceId:integration.workspaceId,prefix});
    return (integration.workspaceId==='owner'?owner:member(integration.workspaceId)).app(req,res);
  });

  app.get('/api/v1/auth/status',(req,res)=>{
    const account=viewer(req);
    res.json({required:true,authenticated:!!account,demoMode:false,accountsEnabled:true,viewer:account});
  });
  app.post('/api/v1/auth/login',json,async(req,res)=>{
    const login=req.body?.login;
    if (login===undefined || login==='' || typeof login==='string' && login.trim().toLowerCase()==='owner') {
      res.locals.revokeMemberSession=()=>registry.revokeSession(cookie(req));
      return owner.app(req,res);
    }
    reserveAttempt(req);
    establish(req,res,await registry.login(login,req.body?.password));
  });
  app.post('/api/v1/auth/activate',json,async(req,res)=>{
    reserveAttempt(req);
    establish(req,res,await registry.activate(req.body?.invitation,req.body?.password));
  });
  app.post('/api/v1/auth/logout',(req,res)=>{
    const account=viewer(req);
    if (account) checkWorkspace(req,account,false);
    registry.revokeSession(cookie(req));
    owner.revokeBrowserSession(cookie(req));
    res.clearCookie(sessionName,{path:'/api'}).json({ok:true});
  });

  app.get('/api/v1/account',(req,res)=>res.json(requireViewer(req)));
  app.patch('/api/v1/account/preferences',json,(req,res)=>res.json(registry.preference(requireViewer(req),req.body?.theme)));
  app.get('/api/v1/account/integrations',(req,res)=>res.json({integrations:registry.integrations(requireViewer(req))}));
  app.post('/api/v1/account/integrations',json,(req,res)=>res.status(201).json(registry.issueIntegration(requireViewer(req),req.body?.name)));
  app.post('/api/v1/account/integrations/:id/rotate',json,(req,res)=>{
    res.json(registry.changeIntegration(requireViewer(req),req.params.id,req.body?.version,true));
  });
  app.delete('/api/v1/account/integrations/:id',(req,res)=>{
    registry.changeIntegration(requireViewer(req),req.params.id,Number(req.query.version),false);
    res.json({ok:true});
  });
  app.get('/api/v1/account/members',(req,res)=>{
    requireViewer(req,'owner'); res.json({members:registry.list()});
  });
  app.post('/api/v1/account/members',json,(req,res)=>{
    requireViewer(req,'owner'); res.status(201).json(registry.invite(req.body?.login));
  });
  app.post('/api/v1/account/members/:id/invitation',(req,res)=>{
    requireViewer(req,'owner'); res.json(registry.renewInvitation(req.params.id));
  });
  app.patch('/api/v1/account/members/:id',json,(req,res)=>{
    requireViewer(req,'owner'); res.json(registry.setStatus(req.params.id,req.body?.version,req.body?.status));
  });
  app.post('/api/v1/account/members/:id/revoke',(req,res)=>{
    requireViewer(req,'owner'); res.json(registry.revokeAll(req.params.id));
  });

  app.use((req,res)=>{
    const path=req.path.toLowerCase().replace(/\/+$/,'');
    if(!path.startsWith('/api/v1/') || path==='/api/v1/health') return owner.app(req,res);
    const account=viewer(req);
    if(account) {
      const discovery=(req.method==='GET'||req.method==='HEAD')&&path==='/api/v1/dashboard';
      checkWorkspace(req,account,discovery);
      res.locals.accountViewer=account;
      if(account.role==='member'){
        membersByRequest.set(req,account.id);
        return member(account.id).app(req,res);
      }
    }
    if(!account && req.headers.authorization && !owner.legacyAlertBearer(req))throw new AppError('请登录后继续',401,'UNAUTHORIZED');
    return owner.app(req,res);
  });
  const failure:ErrorRequestHandler=(error,req,res,next)=>{
    if(res.headersSent)return next(error);
    const status=error instanceof AppError ? error.status : Number(error.status)>=400&&Number(error.status)<500 ? Number(error.status) : 500;
    if(status===500)console.error('[accounts]',error.name);
    res.status(status).json({error:status<500?error.message:'账号服务暂时不可用，请重试。',code:error instanceof AppError?error.code:'ACCOUNT_ERROR'});
  };
  app.use(failure);
  return app;
}
