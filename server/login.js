import { execFile } from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {probe,mapping} from './iam.js'
import {check} from './policy.js'

const execute=promisify(execFile)
export async function signIn(run=execute,send=fetch){
 const directory=await mkdtemp(join(tmpdir(),'iris-auth-'))
 const env={HOME:process.env.HOME,PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',CLOUDSDK_CONFIG:directory,CLOUDSDK_CORE_DISABLE_USAGE_REPORTING:'true',CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK:'true',BROWSER:'/usr/bin/open',LANG:'en_US.UTF-8'}
 const command=async args=>(await run('gcloud',args,{env,timeout:180000,maxBuffer:65536})).stdout.trim()
 try{
 await command(['auth','login','--launch-browser','--force','--brief','--quiet'])
 const email=await command(['auth','list','--filter=status:ACTIVE','--format=value(account)'])
 if(!/^[^\s@]+@[^\s@]+$/.test(email)||email.startsWith('-'))throw Error()
 const token=await command(['auth','print-access-token',email])
 const {permissions}=await probe(token,send)({permissions:Object.keys(mapping)})
 const base=permissions.map(key=>mapping[key])
 if(permissions.includes('run.services.update')&&permissions.includes('run.revisions.list'))base.push('releases.rollback')
 return {id:'google',name:email.split('@')[0],email,base,sets:['Observer'],grants:[],denies:[]}
 }catch(error){
 if([401,403,502].includes(error.code))throw error
 check(false,502,'Google login did not finish. Complete the sign-in in your default browser and retry.')
 }finally{await rm(directory,{recursive:true,force:true})}
}
const sessions=new Map()
let pending=false
const lifetime=15*60
export function session(req,port){
 const cookie='iris'+port+'='
 const key=req.headers.cookie?.split(/;\s*/).find(item=>item.startsWith(cookie))?.slice(cookie.length)
 return {key,current:sessions.get(key)}
}
export async function authenticate(req,res,port,initial,login=signIn){
 const {key}=session(req,port)
 const cookie=(value,ttl)=>res.setHeader('Set-Cookie','iris'+port+'='+value+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+ttl)
 if(req.url==='/api/google/logout'){
 sessions.delete(key);cookie('',0);return {ok:true}
 }
 check(!pending,409,'A sign-in is already open.')
 pending=true
 try{
 const user=await login()
 const db=initial()
 db.users=[user]
 db.resources=db.resources.filter(row=>row.id==='notarydash-web')
 const id=randomBytes(32).toString('hex')
 sessions.delete(key)
 sessions.set(id,{db,expires:Date.now()+lifetime*1000})
 setTimeout(()=>sessions.delete(id),lifetime*1000).unref()
 cookie(id,lifetime)
 return {ok:true}
 }finally{pending=false}
}
