import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export function EmployeeTabStrip({children}:{children:ReactNode}) {
  const track=useRef<HTMLDivElement>(null);
  const [edges,setEdges]=useState({left:false,right:false});
  useEffect(()=>{
    const el=track.current!;
    function measure() {
      const right=Math.abs(el.scrollLeft)>1;
      const left=el.scrollWidth-el.clientWidth-Math.abs(el.scrollLeft)>1;
      setEdges(old=>old.left===left && old.right===right?old:{left,right});
    }
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    el.addEventListener('scroll',measure,{passive:true});
    measure();
    return ()=>{observer.disconnect();el.removeEventListener('scroll',measure)};
  },[]);
  const arrow=(right:boolean)=><button type="button" aria-label={right?'تحريك التبويبات يميناً':'تحريك التبويبات يساراً'}
    disabled={right?!edges.right:!edges.left}
    onClick={()=>track.current?.scrollBy({left:(right?1:-1)*track.current.clientWidth*.72,behavior:'smooth'})}
    className="shrink-0 grid place-items-center w-9 h-9 rounded-lg text-teal-700 dark:text-teal-300 bg-background disabled:opacity-30">
    {right?<ChevronRight size={19}/>:<ChevronLeft size={19}/>}
  </button>;
  const scroll=edges.left||edges.right;
  return <nav aria-label="بيانات الموظف" dir="rtl" className="flex items-center min-w-0 gap-1 p-1 mt-2 bg-muted/60 border border-border/40 rounded-xl">
    {scroll && arrow(true)}
    <div ref={track} className="min-w-0 flex-1 overflow-x-auto hide-scrollbar">
      <div className="flex w-max gap-1 whitespace-nowrap text-xs font-bold [&>button]:min-h-[36px]"
        onClick={e=>(e.target as HTMLElement).closest('button')?.scrollIntoView({inline:'nearest',block:'nearest'})}>
        {children}
      </div>
    </div>
    {scroll && arrow(false)}
  </nav>;
}
