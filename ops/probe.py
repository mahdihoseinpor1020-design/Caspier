import json, os, sys, urllib.request, time
acct=os.environ["CF_ACCOUNT"]; tok=os.environ["CF_TOKEN"]
since=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time()-int(os.environ.get("HOURS","24"))*3600))
until=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
def gql(q, v):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/graphql", data=json.dumps({"query":q,"variables":v}).encode(),
        headers={"authorization":"Bearer "+tok,"content-type":"application/json"})
    try: return json.load(urllib.request.urlopen(r, timeout=60))
    except Exception as e: return {"err":str(e)}
q="""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
 workersInvocationsAdaptive(limit:500,filter:{datetime_geq:$s,datetime_leq:$u},orderBy:[sum_requests_DESC]){
  dimensions{scriptName status}
  sum{requests errors subrequests}
  quantiles{cpuTimeP50 cpuTimeP90 cpuTimeP99 cpuTimeP999 wallTimeP50 wallTimeP99}
 }}}}"""
res=gql(q,{"a":acct,"s":since,"u":until})
if res.get("errors") or "err" in res: print("GQL1", json.dumps(res)[:1500])
else:
  for r in res["data"]["viewer"]["accounts"][0]["workersInvocationsAdaptive"]:
    d=r["dimensions"];s=r["sum"];qq=r["quantiles"]
    print(f'{d["scriptName"]:22} {d["status"]:22} req={s["requests"]:6} err={s["errors"]:5} subreq={s["subrequests"]:6} cpu50={qq["cpuTimeP50"]} cpu90={qq["cpuTimeP90"]} cpu99={qq["cpuTimeP99"]} cpu999={qq["cpuTimeP999"]} wall50={qq["wallTimeP50"]} wall99={qq["wallTimeP99"]}')
# hourly error series per script
q2="""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
 workersInvocationsAdaptive(limit:2000,filter:{datetime_geq:$s,datetime_leq:$u,status_neq:"success"},orderBy:[datetimeHour_ASC]){
  dimensions{scriptName status datetimeHour} sum{requests} }}}}"""
res=gql(q2,{"a":acct,"s":since,"u":until})
if res.get("errors") or "err" in res: print("GQL2", json.dumps(res)[:800])
else:
  for r in res["data"]["viewer"]["accounts"][0]["workersInvocationsAdaptive"]:
    d=r["dimensions"]; print("NONOK", d["datetimeHour"], d["scriptName"], d["status"], r["sum"]["requests"])
# Durable Objects
q3="""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
 durableObjectsInvocationsAdaptiveGroups(limit:200,filter:{datetime_geq:$s,datetime_leq:$u}){
  dimensions{scriptName namespaceId status} sum{requests errors} quantiles{cpuTimeP50 cpuTimeP99 wallTimeP99}}}}}"""
res=gql(q3,{"a":acct,"s":since,"u":until})
if res.get("errors") or "err" in res: print("GQL3", json.dumps(res)[:800])
else:
  for r in res["data"]["viewer"]["accounts"][0]["durableObjectsInvocationsAdaptiveGroups"]:
    print("DO", json.dumps(r))
