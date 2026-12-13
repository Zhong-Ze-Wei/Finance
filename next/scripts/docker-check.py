"""Isolated Docker deployment check. Requires an already-built image, never uses live volumes."""
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
import uuid

image = sys.argv[1] if len(sys.argv) == 2 else "holdings-observer:recovery-check"
name = "finance-check-" + uuid.uuid4().hex[:12]
volume = name + "-data"

def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, stderr=subprocess.PIPE).strip()

def js(source):
    return json.loads(docker("exec", name, "node", "--input-type=module", "-e", source))

request = """
const origin='http://127.0.0.1:3100';
const headers={Authorization:`Bearer ${process.env.API_TOKEN}`,'Content-Type':'application/json'};
async function read(path,options={}){const r=await fetch(origin+path,{...options,headers});if(!r.ok)throw new Error(`HTTP ${r.status}`);return r.json();}
"""

try:
    docker("volume", "create", volume)
    with tempfile.TemporaryDirectory(prefix="finance-container-check-") as directory:
        env = os.path.join(directory, "isolated.env")
        with open(env, "x") as file:
            os.chmod(env, 0o600)
            file.write("API_TOKEN=" + secrets.token_hex(32) + "\nALERT_API_TOKEN=" + secrets.token_hex(32) + "\nDEMO_MODE=true\nPUBLIC_BASE_PATH=/finance\n")
        docker("run", "-d", "--name", name, "--network", "none", "--read-only", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges:true", "--memory", "512m", "--cpus", "1",
               "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m,mode=1777", "--env-file", env,
               "--mount", "type=volume,src=" + volume + ",dst=/app/data", image)
    for attempt in range(40):
        try:
            ready = js(request + "console.log(JSON.stringify(await read('/api/v1/health')))")
            break
        except subprocess.CalledProcessError:
            time.sleep(0.25)
    else:
        raise RuntimeError("Container did not become healthy")
    initial = js(request + """
const unauth=await fetch(origin+'/api/v1/dashboard');if(unauth.status!==401)throw new Error('Auth not enforced');
const d=await read('/api/v1/dashboard');if(!d.settings.demoMode||d.positions.length<2)throw new Error('Fixture mode not active');
const html=await (await fetch(origin+'/')).text();
const assets=[...html.matchAll(/(?:src|href)="(\/finance\/assets\/[^\"]+)"/g)].map(m=>m[1]);
if(assets.length<2)throw new Error('Subpath build not found');
for(const asset of assets){const r=await fetch(origin+asset.replace(/^\/finance/,''));if(!r.ok||r.headers.get('content-type')?.includes('text/html'))throw new Error('Asset unavailable');}
const before=await read('/api/v1/events');
const preview=await read('/api/v1/reports/preview');
if(!preview.body.includes('今日规则触发') || preview.channelIds.length)throw new Error('Preview mismatch');
const after=await read('/api/v1/events');
if(JSON.stringify(before)!==JSON.stringify(after))throw new Error('Preview persisted records');
const scoped={Authorization:`Bearer ${process.env.ALERT_API_TOKEN}`,'Content-Type':'application/json','Idempotency-Key':'container-scope-check'};
const denied=await fetch(origin+'/api/v1/dashboard',{headers:scoped});
if(denied.status!==403)throw new Error('Scoped token can read dashboard');
const submit=()=>fetch(origin+'/api/v1/alerts',{method:'POST',headers:scoped,body:JSON.stringify({title:'容器验收',body:'仅本地预览',channelIds:['demo:email']})});
const first=await submit();if(first.status!==202)throw new Error('Scoped submit failed');
const receipt=await first.json(), again=await(await submit()).json();
if(receipt.id!==again.id)throw new Error('Scoped retry duplicated event');
const delivery=await fetch(origin+receipt.deliveriesUrl.replace(/^\/finance/,''),{headers:scoped});
if(!delivery.ok||(await delivery.json()).deliveries.length!==1)throw new Error('Scoped delivery lookup failed');
const event=await read('/api/v1/reports/generate',{method:'POST',body:'{}'});
await read('/api/v1/events/'+encodeURIComponent(event.id)+'/view',{method:'PATCH',body:JSON.stringify({version:0,read:true,archived:true})});
console.log(JSON.stringify({positions:d.positions.length,rules:d.rules.length,eventId:event.id,assets:assets.length,uid:process.getuid()}));
""")
    docker("restart", "--time", "30", name)
    for attempt in range(40):
        try:
            result = js(request + "console.log(JSON.stringify(await read('/api/v1/events?view=archived')))")
            break
        except subprocess.CalledProcessError:
            time.sleep(0.25)
    else:
        raise RuntimeError("Container restart did not recover")
    assert any(event["id"] == initial["eventId"] for event in result["events"])
    assert any(view["id"] == initial["eventId"] and view["read"] and view["archived"] for view in result["views"])
    docker("exec", name, "node", "scripts/backup.ts", "/tmp/restore-check.sqlite")
    restored = js("import {checkRestore} from './scripts/restore-check.ts';console.log(JSON.stringify(await checkRestore('/tmp/restore-check.sqlite')))")
    assert restored["ok"]
    inspect = json.loads(docker("inspect", name))[0]
    print(json.dumps({"ok": True, "image": inspect["Image"], "uid": initial["uid"], "network": inspect["HostConfig"]["NetworkMode"],
                      "readOnlyRoot": inspect["HostConfig"]["ReadonlyRootfs"], "memoryLimitBytes": inspect["HostConfig"]["Memory"],
                      "positions": initial["positions"], "rules": initial["rules"], "staticAssets": initial["assets"],
                      "reportPreviewReadOnly": True, "scopedAlertRoundTrip": True, "restartPreservedEventView": True, "restore": restored}, indent=2))
finally:
    subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(["docker", "volume", "rm", volume], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
