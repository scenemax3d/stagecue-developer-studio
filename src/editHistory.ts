import {useEffect,useRef,useState, type FormEvent, type SetStateAction} from "react";
import {schema, type Show} from "./model";
import {readEditHistory,sceneOf,writeEditHistory} from "./storage";
import {developer} from "./localhost";

const limit = 100;
type Frame = {draft:Show; index:number};
type Timeline = {past:Frame[]; current:Frame; future:Frame[]};

// Adjacent frames share every unchanged object. Saving the entire graph in
// one IndexedDB request preserves that sharing and never includes media bytes.
export function useEditHistory(show:Show, initialIndex:number, enabled:boolean) {
  const active = developer && enabled;
  const [timeline,update] = useState<Timeline>(()=>({
    past:[],future:[],
    current:{draft:{...structuredClone(show),collection:sceneOf(show)},index:initialIndex},
  }));
  const [loading,setLoading] = useState(active);
  const [warning,warn] = useState(false);
  const [revision,refresh] = useState(0);
  const pending = useRef<EventTarget|null>(null);
  const last = useRef<{field:EventTarget;time:number}|null>(null);
  // The editor remounts on a different saved script. Only resume a checkpoint
  // whose saved data still matches, including changes made by another tab.
  const initial = useRef(timeline.current.draft);
  useEffect(()=>{
    if (!active) return;
    let disposed=false;
    const draft=initial.current;
    readEditHistory<Timeline>(draft.showId).then(history=>{
      if(disposed || !history) return;
      if(JSON.stringify(schema.parse(history.current.draft))===JSON.stringify(schema.parse(draft)))
        update(history);
    }).catch(()=>{if(!disposed) warn(true)}).finally(()=>{if(!disposed) setLoading(false)});
    return ()=>{disposed=true};
  },[active]);

  function boundary(){last.current=null; pending.current=null}
  function capture(e:FormEvent) {
    const field=e.target;
    if (field instanceof HTMLTextAreaElement ||
        (field instanceof HTMLInputElement && ["text","number","range","url","color"].includes(field.type))) {
      pending.current=field;
      // React handles the field change after its capture handler.
      setTimeout(()=>{if(pending.current===field) pending.current=null},0);
    }
  }
  function set(value:SetStateAction<Show>){
    const field=pending.current;
    const time=performance.now();
    const merge=field && last.current?.field===field && time-last.current.time<900;
    last.current=field ? {field,time} : null;
    update(old=>{
      const draft=typeof value==="function"?value(old.current.draft):value;
      if(draft===old.current.draft) return old;
      const current={draft,index:Math.min(old.current.index,draft.states.length-1)};
      if(!active) return {...old,current};
      if(JSON.stringify(draft)===JSON.stringify(old.current.draft)) return old;
      const past=merge && old.past.length ? old.past : [...old.past,old.current].slice(-limit);
      return {current,past,future:[]};
    });
  }
  function index(value:number){
    boundary();
    update(old=>({...old,current:{...old.current,index:value}}));
  }
  function move(redo:boolean) {
    boundary();
    update(({past,current,future})=>!(redo ? future : past).length ? {past,current,future} : redo
      ? {past:[...past,current],current:future[future.length-1],future:future.slice(0,-1)}
      : {past:past.slice(0,-1),current:past[past.length-1],future:[...future,current]});
    refresh(n=>n+1);
  }
  async function checkpoint(){
    boundary();
    if(!active) return true;
    try {
      await writeEditHistory(show.showId,timeline);
      warn(false);
      return true;
    } catch {
      warn(true);
      return false;
    }
  }
  return {active,loading,warning,revision,capture,boundary,checkpoint,
    d:timeline.current.draft,idx:timeline.current.index,set,index,move,
    undo:timeline.past.length,redo:timeline.future.length};
}
