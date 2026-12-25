// Turn named network cues into local callbacks. Never open a relay for a browser project.
export function soloStage(source: string) {
  const handlers = new Map<string,string>();
  const entrySource = source.replace(/^\uFEFF/,"").replace(/\r/g,"")
    .replace(/^([ \t]*)network\.on\s*\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)\s*=\s*do[ \t]*\n([\s\S]*?)^\1end do\b/gim,
    (_,indent,name:string,arg:string,body:string) => {
      let depth = 0;
      for (const line of body.split("\n")) {
        const code = line.trim().toLowerCase();
        if (code === "do async") depth++;
        else if (code === "end do") depth--;
        else if (/\bdo\b/.test(code)) throw Error("Unsupported nested block in cue " + name);
        if (depth < 0) throw Error("Unexpected end do in " + name);
      }
      if (depth || handlers.has(name) || /\bnetwork\./i.test(body) || new RegExp("\\b"+arg+"\\b","i").test(body))
        throw Error("Cannot run this cue locally: " + name);
      handlers.set(name, body);
      return "";
    })
    .replace(/^[ \t]*(?:wait for network\.ready == 1|network\.broadcast\s*\("studio_player_ready"\)|\/\/\$\[multiplayer_[^\n]*)[ \t]*$/gim, "");
  if (/\bnetwork\./i.test(entrySource)) throw Error("Multiplayer scripts require a server. Attach a solo SceneMax scene.");
  return {entrySource, handlers};
}
