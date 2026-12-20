local K={owner="",                                                      script_id="",script_key="",
notify=true}local A=                                                   "https://api.keysyste"..
"m.pro"local C= --[[]]                                                "https://cdn.keysyste"..
"m.pro"local H=game:                                                 GetService("HttpService")
local T=request or                                                  http_request or(syn and syn.
request)or(http and                                                http.request)local function
N(t,m)if K.notify==                                               false then return end pcall(
function()local s=game                                            :GetService("StarterGui")if
s and s.SetCore then s                                           :SetCore("SendNotification",
{Title=tostring(t),                                             Text=tostring(m),Duration=4}
)end end)end local                                             function S(c,m,d)return{code
=tostring(c),message=                                         tostring(m or""),data=d}end
local function F(c,m)                                        N("keysystem",m)return S(c,m
)end local function W(                                      )local g=gethwid or(syn and
syn.gethwid)if type(g)                                     =="function"then local o,v=
pcall(g)if o and type(                                    v)=="string"then return v
end end local o,v=                                       pcall(function()return game:
GetService( --[[----]]                                  "RbxAnalyticsService"):
GetClientId()end)                                      return o and v or""end local
function P(p,b)if                                     type(T)~="function"then
return nil end local o                                ,r=pcall(T,{Url=A.. --[[--]]
"/api/v1/public/"..                                  tostring(p),Method="POST",
Headers={[ --[[-----]]                              "Content-Type"]= --[[-----]]
"application/json"},                               Body=H:JSONEncode(b)})if not
o or type(r)~="table"                             or type(r.Body)~="string"
then return nil end                              local d,v=pcall(function()
return H:JSONDecode(r.                          Body)end)if not d or type(v)
~="table"then return                           nil end return v end --[[-]]
function K.check_key(k                        )if type(K.owner)~="string"
or K.owner==""then                           return F("NOT_CONFIGURED",
"Set api.owner first."                      )end k=tostring(k or K.
script_key or""):gsub(                     "%s","")if k==""then return
F("KEY_EMPTY", --[[-]]                    "No key provided.")end local
r=P("keycheck",{handle                   =tostring(K.owner),key=k,
hwid=W()})if not r                       then return F( --[[-------]]
"NETWORK_ERROR",                        "Could not reach the "..
"key server.")end if r                 .ok==true and r.valid==true
then return S( --[[-]]                "KEY_VALID","Key is valid.",
{auth_expire=r. --[[]]               expiresAt,total_executions=r
.uses,bound=r.bound,                note=r.note,last_used=r.
lastUsedAt})end local              c=(type(r.error)=="table"and
r.error.code)or --[[]]            "invalid_key"local m=(type(r
.error)=="table"and r.           error.message)or --[[-----]]
"This key is not vali"          .."d."local M={key_banned=
"KEY_BANNED", --[[--]]         key_expired="KEY_EXPIRED",
device_mismatch=              "KEY_HWID_LOCKED", --[[---]]
hwid_required= --[[-]]       "KEY_HWID_REQUIRED"}return
F(M[c]or --[[-------]]       "KEY_INCORRECT",m)end --[[]]

function K.load_script(key)
    local info, status = K.get_script_info()
    if not info then return false, status end
    if type(info.buildId) ~= "string" or not info.buildId:match("^[a-f0-9]+$") or #info.buildId ~= 32 then
        return false, F("INVALID_RESPONSE", "The server returned invalid build settings.")
    end
    key = tostring(key or K.script_key or ""):gsub("%s", "")
    if key ~= "" then
        script_key = key
        _G.script_key = key
        _G.script_Key = key
    end
    local url = C .. "/" .. tostring(K.owner) .. "/" .. tostring(K.script_id)
        .. "?ksbuild=" .. info.buildId
    local body
    pcall(function() body = game:HttpGet(url, true) end)
    if type(body) ~= "string" or body == "" then
        pcall(function() body = HttpGet(url, true) end)
    end
    if type(body) ~= "string" or body == "" then
        return false, F("SCRIPT_NOT_FOUND", "Could not download the script.")
    end
    local compiled, chunk = pcall(loadstring, body)
    if not compiled or type(chunk) ~= "function" then
        return false, F("COMPILE_FAILED", "Script failed to compile.")
    end
    local ran, result = pcall(chunk)
    if not ran then return false, F("RUNTIME_ERROR", tostring(result)) end
    return true, result
end
function K.run()local o,
r=K.load_script()                                return r end function K.
get_script_info()if                               type(K.owner)~="string"or K.
owner==""then return                               nil,F("NOT_CONFIGURED",
"Set api.owner first."                              )end if type(K.script_id)~=
"string"or K.script_id                               ==""then return nil,F(
"NOT_CONFIGURED",(                                    "Set api.script_id "..
"first."))end local r=                                P("script-info",{handle=K.
owner,slug=K.script_id                                 })if not r then return nil,
F("NETWORK_ERROR",(                                     "Could not fetch sc"..
"ript settings. Ple"..                                   "ase try again."))end if r.
ok~=true then local e=                                    type(r.error)=="table"and r.
error or{}if e.code==                                      "not_found"then return nil,
F("SCRIPT_NOT_FOUND",(                                      "The script was not"..
" found or is not l"..                                       "ive."))end return nil,F(
"SCRIPT_INFO_FAILED",(                                        "Could not fetch sc"..
"ript settings. Ple"..                                         "ase try again."))end if
type(r.requiresKey)~=                                           "boolean"then return nil,F(
"INVALID_RESPONSE",(                                             "The server returne"..
"d invalid script s"..                                            "ettings."))end local info={
requiresKey=r. --[[-]]                                            requiresKey,name=r.name,
version=r.version,buildId=r.buildId}                                                 return info,S("SCRIPT_INFO"
,("Script settings fe"                                              .."tched."),info)end --[[-]]
function K. --[[----]]                                               scripthaskey()local info,
status=K. --[[------]]                                                get_script_info()if not info
then return nil,status                                                 end return info.requiresKey,
status end return K                                                      --[[---------------------]]
