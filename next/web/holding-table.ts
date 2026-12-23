import { readText, tableCaptures } from './parse-holdings.ts';

// Read the ordinary ZIP directory before unpacking. Bound the total declared
// uncompressed data, including extra worksheets that won't be imported.
function checkWorkbook(bytes:ArrayBuffer) {
  const view=new DataView(bytes);
  const invalid=()=>new Error('请使用未加密的标准 XLSX 表格，或另存为 CSV。');
  let end=view.byteLength-22;
  for(;end>=Math.max(0,view.byteLength-65557);end--){
    if(view.getUint32(end,true)===0x06054b50 && end+22+view.getUint16(end+20,true)===view.byteLength)break;
  }
  if(end<Math.max(0,view.byteLength-65557))throw invalid();
  const count=view.getUint16(end+10,true);
  let offset=view.getUint32(end+16,true),total=0;
  if(!count || count>300 || offset+view.getUint32(end+12,true)!==end)throw invalid();
  for(let i=0;i<count;i++) {
    if(offset+46>end || view.getUint32(offset,true)!==0x02014b50 || (view.getUint16(offset+8,true)&1))throw invalid();
    total+=view.getUint32(offset+24,true);
    if(total>12*1024*1024)throw new Error('工作簿展开后过大。请只保留持仓行，或另存为 CSV。');
    offset+=46+view.getUint16(offset+28,true)+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
  }
  if(offset!==end)throw invalid();
}

export async function readTableFile(file:File,signal:AbortSignal) {
  if(!file.size || file.size>2*1024*1024)throw new Error('请选择 2 MB 以内的非空表格。');
  if(/\.xlsx$/i.test(file.name)) {
    const bytes=await file.arrayBuffer();
    signal.throwIfAborted();
    checkWorkbook(bytes);
    const {readSheet}=await import('read-excel-file/browser');
    signal.throwIfAborted();
    const cells=await readSheet(bytes,{parseNumber:value=>value}).catch(()=>{
      throw new Error('无法读取首张工作表。请检查表格或另存为 CSV。');
    });
    signal.throwIfAborted();
    return tableCaptures(cells);
  }
  if(!/\.(?:csv|tsv|txt)$/i.test(file.name))throw new Error('支持 XLSX、CSV、TSV 或 TXT 文件。');
  const bytes=await file.arrayBuffer();
  let text:string;
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch {text=new TextDecoder('gb18030').decode(bytes);}
  return readText(text);
}
