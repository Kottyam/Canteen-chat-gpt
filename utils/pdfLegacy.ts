import{jsPDF}from'jspdf';import{Filesystem,Directory}from'@capacitor/filesystem';import{Share}from'@capacitor/share';import{Capacitor}from'@capacitor/core';import{Order,Prices,User}from'../types';import{EmployeeAdjustmentForReport}from'../services/employeeAdjustments';import{historicalMemberName,memberDisplayMobile}from'./memberIdentity';import{dailyFinancialPresentation}from'./orderFinancialPresentation';import type{OrderSpecialSnapshots,SpecialFlag}from'../services/poolingSpecials';
const BRAND_GREEN=[5,150,105] as const;const fallbackNames:Record<string,string>={morningTea:'Morning Tea',lunchMeals:'Meals',lunchEgg:'Egg',lunchFishMeat:'Fish/Meat',eveningTea:'Evening Tea'};
const safeUsers=(v:User[]|undefined|null):User[]=>Array.isArray(v)?v:[];const safeOrders=(v:Order[]|undefined|null):Order[]=>Array.isArray(v)?v:[];const safeAdjustments=(v:EmployeeAdjustmentForReport[]|undefined|null):EmployeeAdjustmentForReport[]=>Array.isArray(v)?v:[];const safePrices=(v:Prices|undefined|null):Prices=>v||{morningTea:8,lunchMeals:40,lunchEgg:10,lunchFishMeat:25,eveningTea:8};
export function orderTotal(order:Order,prices:Prices){return Object.keys(order.items||{}).reduce((s,k)=>s+((order.items[k]?Math.max(1,Number(order.itemQuantities?.[k]||1)):0)*Number(order.itemPrices?.[k]??(k in prices?prices[k as keyof Prices]:0))),0)}
export function guestOrderTotal(order:Order,prices:Prices){return Object.keys(order.guestItems||{}).reduce((s,k)=>s+((order.guestItems?.[k]?Math.max(1,Number(order.guestItemQuantities?.[k]||1)):0)*Number(order.guestItemPrices?.[k]??(k in prices?prices[k as keyof Prices]:0))),0)}
export function orderText(order:Order){return Object.keys(order.items||{}).filter(k=>order.items[k]).map(k=>order.itemNames?.[k]||fallbackNames[k]||k).join(', ')||'No items'}
export function uniqueOrderedDays(orders:Order[],employeeId:string,start:string,end:string){return new Set(safeOrders(orders).filter(o=>o.employeeId===employeeId&&o.date>=start&&o.date<=end&&o.status!=='cancelled'&&Object.keys(o.items||{}).some(k=>o.items[k])).map(o=>o.date)).size}
export function deliverPdf(doc:jsPDF,filename:string){return(async()=>{const blob=doc.output('blob');if(Capacitor.isNativePlatform()){const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onloadend=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=reject;reader.readAsDataURL(blob)});await Filesystem.writeFile({path:filename,data:base64,directory:Directory.Cache,recursive:true});const uri=await Filesystem.getUri({path:filename,directory:Directory.Cache});try{await Share.share({title:filename,text:'GoCanteen PDF report',url:uri.uri,dialogTitle:'View or send PDF'});}finally{try{await Filesystem.deleteFile({path:filename,directory:Directory.Cache})}catch{}}return}const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)})()}
interface ReportRow{type:'MEMBER ORDER'|'GUEST ORDER'|'ADMIN ADDED'|'COMPANY CONTRIBUTION';description:string;qty:string;amount:number}interface MemberGroup{name:string;mobile:string;rows:ReportRow[];total:number;memberTotal:number;grandTotal:number;companyContribution:number}
const COLS=[8,24,23,20,53,12,22,24] as const;const MARGIN=12;const TABLE_WIDTH=COLS.reduce((sum,w)=>sum+w,0);const COL_X=COLS.reduce<number[]>((xs,w,i)=>{xs.push(i===0?MARGIN:xs[i-1]+COLS[i-1]);return xs},[]);const TABLE_RIGHT=MARGIN+TABLE_WIDTH;const HEADER_H=11;const ROW_LINE_H=4.6;const PAGE_BOTTOM=280;const money=(value:number)=>`Rs.${Number(value||0).toFixed(2)}`;
const findUserForCode=(users:User[],code:string)=>safeUsers(users).find(x=>x.identityId===code||x.id===code||x.mobile===code);const identityForOrder=(users:User[],order:Order)=>{const u=findUserForCode(users,order.memberIdentityId||order.employeeId);return{name:historicalMemberName(order.memberNameSnapshot,u?.name,u?.status||(order.memberDeleted?'deleted':undefined)),mobile:order.memberMobileSnapshot||memberDisplayMobile({mobile_number:u?.mobile})||'',user:u,identityId:order.memberIdentityId||u?.identityId||''}};const adjustmentIdentity=(users:User[],a:EmployeeAdjustmentForReport)=>findUserForCode(users,a.employeeCode)?.identityId||a.employeeCode;
function orderRows(order:Order):ReportRow[]{const rows:ReportRow[]=[];Object.keys(order.items||{}).filter(c=>order.items[c]).forEach(c=>{const q=Math.max(1,Number(order.itemQuantities?.[c]||1));const unit=Number(order.itemPrices?.[c]??0);const gross=unit*q;const amount=gross;rows.push({type:'MEMBER ORDER',description:order.itemNames?.[c]||fallbackNames[c]||c,qty:String(q),amount})});Object.keys(order.guestItems||{}).filter(c=>order.guestItems[c]).forEach(c=>{const q=Math.max(1,Number(order.guestItemQuantities?.[c]||1));const unit=Number(order.guestItemPrices?.[c]??0);rows.push({type:'GUEST ORDER',description:order.guestItemNames?.[c]||order.itemNames?.[c]||fallbackNames[c]||c,qty:String(q),amount:unit*q})});return rows}
const orderIdentityKey=(users:User[],order:Order)=>order.memberIdentityId||findUserForCode(users,order.employeeId)?.identityId||'';
function buildDailyGroups(date:string,usersInput:User[]|undefined|null,ordersInput:Order[]|undefined|null,pricesInput:Prices|undefined|null,adjustmentsInput:EmployeeAdjustmentForReport[]|undefined|null):MemberGroup[]{const users=safeUsers(usersInput),orders=safeOrders(ordersInput),prices=safePrices(pricesInput),adjustments=safeAdjustments(adjustmentsInput);const day=orders.filter(o=>o.date===date&&o.status!=='cancelled');const extras=adjustments.filter(a=>a.adjustment_date===date);const codes=[...new Set([...day.map(o=>orderIdentityKey(users,o)),...extras.map(a=>adjustmentIdentity(users,a))])].filter(Boolean);return codes.map(code=>{const os=day.filter(o=>orderIdentityKey(users,o)===code);const u=users.find(x=>x.identityId===code);const extra=extras.filter(a=>adjustmentIdentity(users,a)===code);const first=os.find(o=>o.memberNameSnapshot||o.memberMobileSnapshot);const name=historicalMemberName(first?.memberNameSnapshot||extra[0]?.member_name_snapshot,u?.name,u?.status||(first?.memberDeleted?'deleted':undefined));const mobile=first?.memberMobileSnapshot||extra[0]?.member_mobile_snapshot||memberDisplayMobile({mobile_number:u?.mobile})||'';const rows=os.flatMap(order=>orderRows(order));extra.forEach(a=>rows.push({type:'ADMIN ADDED',description:a.description?.trim()||'Added Amount',qty:'—',amount:Number(a.amount||0)}));const financial=dailyFinancialPresentation(os,extra);const grossAdminAdded=extra.reduce((sum,a)=>sum+Number(a.amount||0),0);const grandTotal=financial.grossMemberFood+financial.grossGuestFood+grossAdminAdded;return{name,mobile,rows,total:financial.totalPayable,memberTotal:financial.totalPayable,grandTotal,companyContribution:financial.companyContribution}}).filter(g=>g.rows.length>0)}
function buildMonthlyGroups(month:number,year:number,usersInput:User[]|undefined|null,ordersInput:Order[]|undefined|null,pricesInput:Prices|undefined|null,adjustmentsInput:EmployeeAdjustmentForReport[]|undefined|null,billingStart?:string,billingEnd?:string):MemberGroup[]{const users=safeUsers(usersInput),orders=safeOrders(ordersInput),adjustments=safeAdjustments(adjustmentsInput);const monthStart=`${year}-${String(month).padStart(2,'0')}-01`;const monthEnd=new Date(year,month,0).toISOString().slice(0,10);const start=billingStart||monthStart;const end=billingEnd||monthEnd;const monthOrders=orders.filter(o=>o.date>=start&&o.date<=end&&o.status!=='cancelled');const monthAdjustments=adjustments.filter(a=>a.adjustment_date>=start&&a.adjustment_date<=end);const activeCodes=[...new Set([...monthOrders.map(o=>orderIdentityKey(users,o)),...monthAdjustments.map(a=>adjustmentIdentity(users,a))])].filter(Boolean);return activeCodes.map(code=>{const u=users.find(x=>x.identityId===code);const os=monthOrders.filter(o=>orderIdentityKey(users,o)===code);const extra=monthAdjustments.filter(a=>adjustmentIdentity(users,a)===code);const first=os.find(o=>o.memberNameSnapshot||o.memberMobileSnapshot);const name=historicalMemberName(first?.memberNameSnapshot||extra[0]?.member_name_snapshot,u?.name,u?.status||(first?.memberDeleted?'deleted':undefined));const mobile=first?.memberMobileSnapshot||extra[0]?.member_mobile_snapshot||memberDisplayMobile({mobile_number:u?.mobile})||'';const grouped=new Map<string,ReportRow>();const add=(type:ReportRow['type'],identity:string,description:string,qty:number,amount:number)=>{const key=`${type}::${identity}`;const old=grouped.get(key);if(old){old.qty=String(Number(old.qty||0)+qty);old.amount+=amount}else grouped.set(key,{type,description,qty:String(qty),amount})};os.forEach(order=>{Object.keys(order.items||{}).filter(c=>order.items[c]).forEach(c=>{const q=Math.max(1,Number(order.itemQuantities?.[c]||1));const unit=Number(order.itemPrices?.[c]??0);const amount=unit*q;add('MEMBER ORDER',c,order.itemNames?.[c]||fallbackNames[c]||c,q,amount)});Object.keys(order.guestItems||{}).filter(c=>order.guestItems[c]).forEach(c=>{const q=Math.max(1,Number(order.guestItemQuantities?.[c]||1));const unit=Number(order.guestItemPrices?.[c]??0);add('GUEST ORDER',c,order.guestItemNames?.[c]||order.itemNames?.[c]||fallbackNames[c]||c,q,unit*q)})});extra.forEach(a=>{const key=`ADMIN ADDED::${a.id||a.adjustment_date+'::'+a.description}`;grouped.set(key,{type:'ADMIN ADDED',description:a.description?.trim()||'Added Amount',qty:'—',amount:Number(a.amount||0)})});const financial=dailyFinancialPresentation(os,extra);const grossAdminAdded=extra.reduce((sum,a)=>sum+Number(a.amount||0),0);const grandTotal=financial.grossMemberFood+financial.grossGuestFood+grossAdminAdded;const rows=[...grouped.values()];return{name,mobile,rows,total:financial.totalPayable,memberTotal:financial.totalPayable,grandTotal,companyContribution:financial.companyContribution}}).filter(g=>Array.isArray(g.rows)&&g.rows.length>0)}
function textLines(doc:jsPDF,text:string,width:number){return doc.splitTextToSize(String(text??''),Math.max(5,width-4)) as string[]}function rowHeight(doc:jsPDF,row:ReportRow){const cells=[row.type,row.description,row.qty,money(row.amount)];const max=Math.max(...cells.map((value,i)=>textLines(doc,value,[COLS[3],COLS[4],COLS[5],COLS[6]][i]).length));return Math.max(8,max*ROW_LINE_H+3)}
function drawOrderHeader(doc:jsPDF,title:string,period:string,canteenName:string,generatedAt:string){doc.setTextColor(...BRAND_GREEN);doc.setFont('helvetica','bold');doc.setFontSize(19);doc.text('GO CANTEEN',105,14,{align:'center'});doc.setTextColor(35,35,35);doc.setFont('helvetica','normal');doc.setFontSize(10);doc.text('Canteen Management System',105,22,{align:'center'});doc.setFont('helvetica','bold');doc.setFontSize(13);doc.text(title,105,30,{align:'center'});doc.setFont('helvetica','normal');doc.setFontSize(9);doc.text(period,105,37,{align:'center'});const nameLines=textLines(doc,`Canteen Name: ${canteenName}`,82);nameLines.forEach((line,i)=>doc.text(line,MARGIN,45+i*3.8));doc.setFontSize(8);const generatedLines=textLines(doc,`Generated: ${generatedAt}`,82);generatedLines.forEach((line,i)=>doc.text(line,210-MARGIN,45+i*3.8,{align:'right'}));return 55+Math.max(nameLines.length,generatedLines.length)*1.5}
function drawHeader(doc:jsPDF,title:string,period:string){doc.setTextColor(...BRAND_GREEN);doc.setFont('helvetica','bold');doc.setFontSize(19);doc.text('GO CANTEEN',148.5,14,{align:'center'});doc.setTextColor(30,30,30);doc.setFontSize(10);doc.text('GO CANTEEN MANAGEMENT SYSTEM',148.5,22,{align:'center'});doc.setFontSize(13);doc.text(title,148.5,30,{align:'center'});doc.setFont('helvetica','normal');doc.setFontSize(9);doc.text(period,105,37,{align:'center'});return 44}
function drawTableHeader(doc:jsPDF,y:number){doc.setFillColor(245,247,246);doc.setDrawColor(150,150,150);doc.setLineWidth(.25);doc.rect(MARGIN,y,TABLE_WIDTH,HEADER_H,'FD');const labels=['Sl No','Member','Mobile Number','Type','Food Item / Description','Qty','Amount','GRAND TOTAL'];doc.setTextColor(25,25,25);doc.setFont('helvetica','bold');doc.setFontSize(7.5);labels.forEach((label,i)=>{const x=COL_X[i];doc.text(label,x+COLS[i]/2,y+HEADER_H/2+2.7,{align:'center'});if(i<labels.length-1)doc.line(COL_X[i+1],y,COL_X[i+1],y+HEADER_H)});doc.setFont('helvetica','normal');return y+HEADER_H}
function drawGroup(doc:jsPDF,y:number,group:MemberGroup,index:number):number{const rows=Array.isArray(group.rows)?group.rows:[];const heights=rows.map(r=>rowHeight(doc,r));const groupHeight=heights.reduce((s,h)=>s+h,0);let rowY=y;doc.setDrawColor(170,170,170);doc.setLineWidth(.2);rows.forEach((row,ri)=>{const h=heights[ri];const values=[ri===0?String(index):'',ri===0?group.name:'',ri===0?group.mobile:'',row.type,row.description,row.qty,money(row.amount)];values.forEach((value,ci)=>{const x=COL_X[ci];doc.rect(x,rowY,COLS[ci],h);if(value){doc.setFont('helvetica',ci===1?'bold':'normal');doc.setFontSize(ci===1?7.2:7);const lines=textLines(doc,value,COLS[ci]);const totalH=lines.length*ROW_LINE_H;const startY=rowY+(h-totalH)/2+3.5;lines.forEach((line,li)=>{const centered=ci===6;doc.text(line,centered?x+COLS[ci]/2:x+2,startY+li*ROW_LINE_H,{align:centered?'center':'left'})})}});rowY+=h});const totalX=COL_X[7];doc.setFont('helvetica','bold');doc.setFontSize(8);doc.rect(totalX,y,COLS[7],groupHeight);if(groupHeight>0){const baseline=y+(groupHeight-ROW_LINE_H)/2+3.5;doc.text(money(group.grandTotal),totalX+COLS[7]/2,baseline,{align:'center'})}return y+groupHeight}
function drawMemberSummary(doc:jsPDF,y:number,group:MemberGroup):number{const lineH=5;const rows:[string,number][]=[['Grand Total',group.grandTotal],['Member Total',group.memberTotal]];if(group.companyContribution>0)rows.push(['Company Contribution',group.companyContribution]);const labelW=62,amountW=48;doc.setFont('helvetica','bold');doc.setFontSize(8);rows.forEach(([label,amount])=>{doc.setDrawColor(170,170,170);doc.setLineWidth(.2);doc.rect(MARGIN,y,labelW,lineH);doc.rect(MARGIN+labelW,y,amountW,lineH);doc.text(label,MARGIN+2,y+3.6);doc.text(money(amount),MARGIN+labelW+amountW-2,y+3.6,{align:'right'});y+=lineH});return y+2}
function drawMonthlyBillSummary(doc:jsPDF,y:number,groups:MemberGroup[],period:string,canteenName:string,generatedAt:string){const rowH=8;const colW=[76,72,TABLE_WIDTH-148] as const;const colX=[MARGIN,MARGIN+colW[0],MARGIN+colW[0]+colW[1]] as const;const drawTableSummaryHeader=(d:jsPDF,yy:number)=>{d.setFillColor(245,247,246);d.setDrawColor(150,150,150);d.setLineWidth(.25);d.rect(MARGIN,yy,TABLE_WIDTH,HEADER_H,'FD');d.setFont('helvetica','bold');d.setFontSize(8);['Member Name','Mobile Number','Monthly Bill'].forEach((label,i)=>{d.text(label,colX[i]+colW[i]/2,yy+7,{align:'center'});if(i<2)d.line(colX[i]+colW[i],yy,colX[i]+colW[i],yy+HEADER_H)});d.setFont('helvetica','normal');return yy+HEADER_H};y=drawTableSummaryHeader(doc,y);groups.forEach(g=>{doc.setFont('helvetica','bold');doc.setFontSize(8);const values=[g.name,g.mobile,money(g.memberTotal)];const heights=values.map((value,i)=>textLines(doc,value,colW[i]).length*ROW_LINE_H+3);const h=Math.max(rowH,...heights);if(y+h>PAGE_BOTTOM){doc.addPage();y=drawOrderHeader(doc,'MEMBER SUMMARY',period,canteenName,generatedAt);y=drawTableSummaryHeader(doc,y)}let x=MARGIN;values.forEach((value,i)=>{doc.rect(x,y,colW[i],h);doc.setFont('helvetica',i===0?'bold':'normal');const lines=textLines(doc,value,colW[i]);const totalH=lines.length*ROW_LINE_H;const startY=y+(h-totalH)/2+3.5;lines.forEach((line,li)=>{const centered=i===2;doc.text(line,centered?x+colW[i]/2:x+2,startY+li*ROW_LINE_H,{align:centered?'center':'left'})});x+=colW[i]});y+=h});return y+2}

export type DailyPdfSpecialDiner={name:string};
export type DailyPdfSpecialItem={name:string;extra:string|null;diners:DailyPdfSpecialDiner[]};
export type DailyPdfSpecialSection={mode:'shared'|'fixed';label:string;items:DailyPdfSpecialItem[]};
export type DailyPdfOptions={pooling?:boolean;specialSnapshots?:OrderSpecialSnapshots};

export function guestSpecialLabel(memberName:string,guestName?:string|null){
  const g=String(guestName||'').trim();
  return g||`Guest of ${memberName||'Member'}`;
}
export function fixedSpecialExtraLabel(pricePaise:number){
  return `Rs.${((Number(pricePaise)||0)/100).toFixed(2)} extra`;
}

export function buildDailySpecialSections(date:string,usersInput:User[]|undefined|null,ordersInput:Order[]|undefined|null,snapshots:OrderSpecialSnapshots|undefined|null):DailyPdfSpecialSection[]{
  const users=safeUsers(usersInput);
  const day=safeOrders(ordersInput).filter(o=>o.date===date&&o.status!=='cancelled');
  if(!day.length||!snapshots)return[];
  type Acc={name:string;extra:string|null;diners:DailyPdfSpecialDiner[];seen:Set<string>};
  const shared=new Map<string,Acc>();
  const fixed=new Map<string,Acc>();
  const sharedOrder:string[]=[];
  const fixedOrder:string[]=[];
  const add=(mode:'shared'|'fixed',code:string,displayName:string,extra:string|null,dinerName:string)=>{
    const name=String(dinerName||'').trim();
    if(!name)return;
    const bucket=mode==='shared'?shared:fixed;
    const order=mode==='shared'?sharedOrder:fixedOrder;
    const key=`${code}::${extra||''}`;
    let item=bucket.get(key);
    if(!item){item={name:displayName,extra,diners:[],seen:new Set()};bucket.set(key,item);order.push(key)}
    if(item.seen.has(name))return;
    item.seen.add(name);
    item.diners.push({name});
  };
  const flagExtra=(flag:SpecialFlag|undefined|null)=>{
    if(!flag)return null;
    if(flag.mode==='fixed')return{mode:'fixed' as const,extra:fixedSpecialExtraLabel(flag.pricePaise)};
    if(flag.mode==='shared')return{mode:'shared' as const,extra:null as string|null};
    return null;
  };
  const memberNameFor=(order:Order)=>{
    const ident=identityForOrder(users,order);
    return ident.name;
  };
  for(const order of day){
    const snap=snapshots[order.id];
    if(!snap)continue;
    const memberName=memberNameFor(order);
    const memberFlags=snap.member||{};
    for(const code of Object.keys(order.items||{})){
      if(!order.items[code])continue;
      const parsed=flagExtra(memberFlags[code]);
      if(!parsed)continue;
      const display=order.itemNames?.[code]||fallbackNames[code]||code;
      add(parsed.mode,code,display,parsed.extra,memberName);
    }
    const guestFlags=snap.guest||{};
    for(const code of Object.keys(order.guestItems||{})){
      if(!order.guestItems?.[code])continue;
      const parsed=flagExtra(guestFlags[code]);
      if(!parsed)continue;
      const display=order.guestItemNames?.[code]||order.itemNames?.[code]||fallbackNames[code]||code;
      add(parsed.mode,code,display,parsed.extra,guestSpecialLabel(memberName,order.guestName));
    }
  }
  const toSection=(mode:'shared'|'fixed',label:string,map:Map<string,Acc>,order:string[]):DailyPdfSpecialSection|null=>{
    const items=order.map(k=>map.get(k)!).filter(i=>i.diners.length).map(i=>({name:i.name,extra:i.extra,diners:i.diners}));
    return items.length?{mode,label,items}:null;
  };
  return [toSection('shared','Shared cost',shared,sharedOrder),toSection('fixed','Fixed price',fixed,fixedOrder)].filter((s):s is DailyPdfSpecialSection=>Boolean(s));
}

function drawDailySpecials(doc:jsPDF,startY:number,specials:DailyPdfSpecialSection[]|undefined|null,period:string,canteenName:string,generatedAt:string){
  if(!specials||!specials.length)return startY;
  let y=startY;
  const newPage=()=>{doc.addPage();y=drawOrderHeader(doc,'SPECIAL ORDERS',period,canteenName,generatedAt)};
  const ensure=(need:number)=>{if(y+need>PAGE_BOTTOM&&y>60)newPage()};
  ensure(24);
  y+=10;
  doc.setDrawColor(...BRAND_GREEN);
  doc.setLineWidth(.6);
  doc.line(MARGIN,y,MARGIN+TABLE_WIDTH,y);
  y+=7;
  doc.setTextColor(...BRAND_GREEN);
  doc.setFont('helvetica','bold');
  doc.setFontSize(13);
  doc.text('SPECIAL ORDERS',MARGIN,y);
  y+=6;
  doc.setTextColor(90,90,90);
  doc.setFont('helvetica','normal');
  doc.setFontSize(8);
  doc.text('Who ordered today\'s specials. Names and items only — this list does not change the bill.',MARGIN,y);
  y+=7;
  const padX=3,titleH=6,nameH=5.8,padTop=3.2,padBot=2.8,barH=7;
  const boxHeight=(count:number)=>padTop+titleH+count*nameH+padBot;
  for(const block of specials){
    ensure(barH+16);
    if(block.mode==='shared')doc.setFillColor(255,247,237);else doc.setFillColor(236,253,245);
    doc.setDrawColor(150,150,150);
    doc.setLineWidth(.25);
    doc.rect(MARGIN,y,TABLE_WIDTH,barH,'FD');
    doc.setFont('helvetica','bold');
    doc.setFontSize(9);
    if(block.mode==='shared')doc.setTextColor(146,64,14);else doc.setTextColor(6,95,70);
    doc.text(block.label,MARGIN+3,y+4.8);
    y+=barH;
    for(const item of block.items){
      const title=item.extra?`${item.name}  (${item.extra})`:item.name;
      const names=item.diners.map(d=>d.name);
      let remaining=names;
      ensure(Math.min(boxHeight(remaining.length),24));
      if(y+boxHeight(remaining.length)>PAGE_BOTTOM&&y>60)newPage();
      while(remaining.length){
        const fit=Math.max(1,Math.floor((PAGE_BOTTOM-y-padTop-titleH-padBot)/nameH));
        const chunk=remaining.slice(0,Math.min(remaining.length,fit));
        remaining=remaining.slice(chunk.length);
        const h=boxHeight(chunk.length);
        doc.setDrawColor(150,150,150);
        doc.setLineWidth(.25);
        doc.setFillColor(255,255,255);
        doc.rect(MARGIN,y,TABLE_WIDTH,h,'FD');
        doc.setTextColor(35,35,35);
        doc.setFont('helvetica','bold');
        doc.setFontSize(9);
        let cursor=y+padTop+4;
        doc.text(title,MARGIN+padX,cursor);
        cursor+=titleH;
        doc.setFont('helvetica','normal');
        doc.setFontSize(9);
        for(const name of chunk){doc.text(name,MARGIN+padX+4,cursor);cursor+=nameH}
        y+=h;
        if(remaining.length)newPage();
      }
    }
    y+=3;
  }
  return y;
}

function drawOverallSummaryPage(doc:jsPDF,title:string,period:string,canteenName:string,generatedAt:string,groups:MemberGroup[]){doc.addPage();let y=drawOrderHeader(doc,title,period,canteenName,generatedAt);const totals=groups.reduce((sum,g)=>{sum.grandTotal+=g.grandTotal;sum.memberTotal+=g.memberTotal;sum.companyContribution+=g.companyContribution;return sum},{grandTotal:0,memberTotal:0,companyContribution:0});const rows:[string,number][]=[['Grand Total',totals.grandTotal],['Member Total',totals.memberTotal]];if(totals.companyContribution>0)rows.push(['Company Contribution',totals.companyContribution]);const labelW=82,amountW=55,lineH=8;doc.setFont('helvetica','bold');doc.setFontSize(10);y+=8;rows.forEach(([label,amount])=>{doc.setDrawColor(150,150,150);doc.setLineWidth(.25);doc.rect(MARGIN,y,labelW,lineH);doc.rect(MARGIN+labelW,y,amountW,lineH);doc.text(label,MARGIN+3,y+5.5);doc.text(money(amount),MARGIN+labelW+amountW-3,y+5.5,{align:'right'});y+=lineH});return y}
function renderGroups(doc:jsPDF,groupsInput:MemberGroup[]|undefined|null,title:string,period:string,canteenName:string,generatedAt:string,addMonthlySummary=false,specials?:DailyPdfSpecialSection[]){const groups=Array.isArray(groupsInput)?groupsInput:[];let y=drawOrderHeader(doc,title,period,canteenName,generatedAt);y=drawTableHeader(doc,y-2);groups.forEach((group,i)=>{const rows=Array.isArray(group.rows)?group.rows:[];const heights=rows.map(r=>rowHeight(doc,r));const groupHeight=heights.reduce((s,h)=>s+h,0);const summaryHeight=(group.companyContribution>0?15:10);if(y+groupHeight+summaryHeight>PAGE_BOTTOM&&y>60){doc.addPage();y=drawOrderHeader(doc,title,period,canteenName,generatedAt);y=drawTableHeader(doc,y-2)}y=drawGroup(doc,y,group,i+1);y=drawMemberSummary(doc,y+2,group)});if(groups.length){const summaryY=drawOverallSummaryPage(doc,addMonthlySummary?'MONTHLY SUMMARY':'DAILY SUMMARY',period,canteenName,generatedAt,groups);if(!addMonthlySummary)drawDailySpecials(doc,summaryY,specials,period,canteenName,generatedAt);if(addMonthlySummary){doc.addPage();let summaryY=drawOrderHeader(doc,'MEMBER SUMMARY',period,canteenName,generatedAt);drawMonthlyBillSummary(doc,summaryY,groups,period,canteenName,generatedAt)}}else{doc.setFont('helvetica','normal');doc.setFontSize(9);doc.text('No valid activity for the selected period.',MARGIN,y+20)}return doc}
const canteenNameForUsers=(users:User[])=>{try{const raw=sessionStorage.getItem('canteen_user');if(raw){const parsed=JSON.parse(raw);if(typeof parsed?.canteenName==='string'&&parsed.canteenName.trim())return parsed.canteenName.trim()}}catch{}return users.find(u=>u.canteenName?.trim())?.canteenName?.trim()||'Go Canteen'};
export function buildDailyPdf(date:string,users:User[],orders:Order[],prices:Prices,adjustments:EmployeeAdjustmentForReport[]=[],options?:DailyPdfOptions,generatedAt?:string){const doc=new jsPDF({orientation:'portrait',unit:'mm',format:'a4'});const specials=options?.pooling?buildDailySpecialSections(date,users,orders,options.specialSnapshots):[];renderGroups(doc,buildDailyGroups(date,users,orders,prices,adjustments),'DAILY ORDER REPORT',`Selected Date: ${date}`,canteenNameForUsers(users),generatedAt||new Date().toLocaleString('en-IN'),false,specials);return doc}
export async function downloadDailyPdf(date:string,users:User[],orders:Order[],prices:Prices,adjustments:EmployeeAdjustmentForReport[]=[],options?:DailyPdfOptions){const doc=buildDailyPdf(date,users,orders,prices,adjustments,options);await deliverPdf(doc,`GoCanteen-Daily-${date}.pdf`)}
export async function downloadMonthlyPdf(month:number,year:number,users:User[]|undefined|null,orders:Order[]|undefined|null,prices:Prices|undefined|null,adjustments:EmployeeAdjustmentForReport[]|undefined|null=[],billingStart?:string,billingEnd?:string){if(month<1||month>12)throw new Error('Invalid monthly PDF calendar month.');const doc=new jsPDF({orientation:'portrait',unit:'mm',format:'a4'});const start=billingStart||`${year}-${String(month).padStart(2,'0')}-01`;const end=billingEnd||new Date(year,month,0).toISOString().slice(0,10);const label=new Date(year,month-1,1).toLocaleString('en-IN',{month:'long',year:'numeric'});const safe=safeUsers(users);renderGroups(doc,buildMonthlyGroups(month,year,users,orders,prices,adjustments,start,end),'MONTHLY ORDER REPORT',`Selected Month: ${label} · Billing Period: ${start} to ${end}`,canteenNameForUsers(safe),new Date().toLocaleString('en-IN'),true);await deliverPdf(doc,`GoCanteen-Monthly-${year}-${String(month).padStart(2,'0')}-${end}.pdf`)}