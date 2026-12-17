// Myers' two-front search splits the edit graph without retaining its trace.
function split(a, b, left, right, start, end) {
 const n=right-left,m=end-start,mid=Math.ceil((n+m)/2),delta=n-m;
 const forward=new Int32Array(2*mid+3).fill(-1),backward=new Int32Array(forward.length).fill(-1),offset=mid+1;
 forward[offset+1]=backward[offset+1]=0;
 const odd=(delta&1)!==0;
 let work=0;
 for(let d=0;d<=mid;d++){
  for(const reverse of [false,true]){
   const front=reverse?backward:forward,other=reverse?forward:backward;
   for(let k=-d;k<=d;k+=2){
    if(++work>1000000)return null;
    const i=offset+k;
    let x=k===-d||(k!==d&&front[i-1]<front[i+1])?front[i+1]:front[i-1]+1;
    let y=x-k;
    if(x<0||y<0||x>n||y>m){front[i]=-1;continue;}
    while(x<n&&y<m&&(reverse?a[right-1-x]===b[end-1-y]:a[left+x]===b[start+y])){x++;y++;}
    front[i]=x;
    const j=offset+delta-k;
    if(reverse===!odd&&j>=0&&j<other.length&&other[j]>=0&&x+other[j]>=n){
     return reverse?[left+n-x,start+m-y]:[left+x,start+y];
    }
   }
  }
 }
 return null;
}

function ranges(a,b){
 const result=[];
 const stack=[[0,a.length,0,b.length]];
 while(stack.length){
  let [l,r,s,e]=stack.pop();
  while(l<r&&s<e&&a[l]===b[s]){l++;s++;}
  while(l<r&&s<e&&a[r-1]===b[e-1]){r--;e--;}
  if(l===r&&s===e)continue;
  if(l===r||s===e){result.push([l,r,s,e]);continue;}
  const positions=new Map();
  for(let i=s;i<e;i++)positions.set(b[i],i);
  let anchor;
  for(let i=l;i<r;i++){
   const j=positions.get(a[i]);
   if(j!==undefined&&(!anchor||Math.abs(i-(l+r)/2)<Math.abs(anchor[0]-(l+r)/2)))anchor=[i,j];
  }
  if(!anchor){result.push([l,r,s,e]);continue;}
  const point=split(a,b,l,r,s,e);
  if(point&&(point[0]>l||point[1]>s)&&(point[0]<r||point[1]<e)){
   stack.push([point[0],r,point[1],e],[l,point[0],s,point[1]]);
  }else{
   // shortcut: distant matches keep a shared anchor when shortest-path search reaches its work cap.
   stack.push([anchor[0]+1,r,anchor[1]+1,e],[l,anchor[0],s,anchor[1]]);
  }
 }
 const joined=[];
 for(const range of result){
  const last=joined.at(-1);
  if(last&&last[1]===range[0]&&last[3]===range[2]){last[1]=range[1];last[3]=range[3];}
  else joined.push(range);
 }
 return joined;
}

const lines=text=>text?.match(/[^\n]*\n|[^\n]+$/g)||[];
const span=(start,end)=>`${end===start?start:start+1},${end-start}`;
function diff({file,before,after}){
 const output=['--- '+(before===null?'/dev/null':file),'+++ '+(after===null?'/dev/null':file)];
 // Avoid millions of line objects for newline-dense inputs. Keep the full changed span visible.
 const old=before??'',next=after??'';
 const dense=s=>{let n=0;for(let i=0;i<s.length;i++)if(s.charCodeAt(i)===10&&++n>100000)return true;return false;};
 if(dense(old)||dense(next)){
  let first=0,end=0;
  while(first<old.length&&old[first]===next[first])first++;
  first=first?old.lastIndexOf('\n',first-1)+1:0;
  while(end<Math.min(old.length,next.length)-first&&old.at(-1-end)===next.at(-1-end))end++;
  while(end&&old[old.length-end-1]!=='\n')end--;
  const part=s=>s.slice(first,s.length-end);
  output.push('@@ 문자 위치 '+first+'부터 변경된 구간 @@');
  if(part(old))output.push('-'+part(old).replace(/\n(?!$)/g,'\n-'));
  if(part(next))output.push('+'+part(next).replace(/\n(?!$)/g,'\n+'));
  return output.join('\n');
 }
 const a=lines(before),b=lines(after);
 function append(line,prefix){
  if(line.endsWith('\n'))output.push(prefix+line.slice(0,-1));
  else output.push(prefix+line,'\\ No newline at end of file');
 }
 for(const [l,r,s,e] of ranges(a,b)){
  output.push(`@@ -${span(l,r)} +${span(s,e)} @@`);
  for(let i=l;i<r;i++)append(a[i],'-');
  for(let i=s;i<e;i++)append(b[i],'+');
 }
 return output.join('\n');
}

module.exports={diff};
