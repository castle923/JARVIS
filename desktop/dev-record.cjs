'use strict';
const ws=require('./dev-workspace.cjs'),fs=require('node:fs/promises'),os=require('node:os');
const {gzip,gunzip}=require('node:zlib'),{promisify}=require('node:util');
const magic=Buffer.from('J35\n');
async function read(file,fallback){
 const stat=await ws.regular(file);
 if(!stat)return fallback;
 const limit=Math.min(Math.floor(os.freemem()/6),require('node:buffer').constants.MAX_STRING_LENGTH);
 if(stat.size>limit)throw Error('기록 복원 메모리 부족');
 const data=await fs.readFile(file);
 if(!data.subarray(0,4).equals(magic))return JSON.parse(data.toString());
 const raw=await promisify(gunzip)(data.subarray(4),{maxOutputLength:limit});
 return JSON.parse(raw.toString());
}
async function write(file,obj){
 const json=JSON.stringify(obj);
 const data=Buffer.byteLength(json)>ws.chunkSize?Buffer.concat([magic,await promisify(gzip)(json,{level:1})]):json;
 await ws.atomic(file,data);
}
module.exports={read,write};
