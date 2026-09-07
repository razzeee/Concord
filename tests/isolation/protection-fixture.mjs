export function protectionWorkload(barrier) {
  const socket = JSON.stringify(`\0${barrier}`);
  return `const fs=require('node:fs');const server=require('node:net').createServer(client=>{client.resume();client.on('end',()=>{client.end();server.close(()=>console.log('authentic output'))})});server.listen(${socket},()=>fs.writeFileSync('protection-ready','ready'));`;
}

export function protectionRelease(barrier) {
  const socket = JSON.stringify(`\0${barrier}`);
  return `const client=require('node:net').connect({path:${socket}});client.on('connect',()=>client.end());client.on('error',()=>process.exit(1));`;
}
