"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Nebula = require("../terminal-nebula");
const fs = require("node:fs");
const vm = require("node:vm");

const action = (repo, group, running = false, kind = "read") => ({ repo, repoName: repo, group, tool:"Read", target:"file.js", kind, running, count:2 });
const session = (opts) => ({ id:"session1", status:"busy", repo:"repo1", repoName:"repo1", activity:[], subagents:[], ...opts });
const config = {maxRepos:3,maxGroups:6};
test("an idle snapshot never invents activity", () => {
	assert.deepEqual(Nebula.buildGraph([session({status:"idle"})],config),{nodes:[],links:[]});
});
test("busy thinking without tools still has a real repo cluster", () => {
	const graph = Nebula.buildGraph([session({})],config);
	assert.equal(graph.nodes.length,1);
	assert.equal(graph.nodes[0].running,true);
	assert.equal(graph.links.length,0);
});
test("folder and real subagent clusters link only to their owning repo", () => {
	const graph = Nebula.buildGraph([session({activity:[action("repo1","src"),action("repo1","src",true),action("repo2","test",true)],subagents:[{id:"a1",type:"review",current:{tool:"Grep",target:"test"}}]})],config);
	assert.equal(graph.nodes.length,5);
	assert.equal(graph.links.length,3);
	const src = graph.nodes.find(n=>n.label==="src");
	assert.equal(src.count,4);
	assert.equal(src.running,true);
	assert.equal(graph.nodes.find(n=>n.label==="review").kind,"agent");
	for(const link of graph.links) {
		assert.ok(graph.nodes.find(n=>n.id===link.from).root);
		assert.ok(graph.nodes.find(n=>n.id===link.to));
	}
});
test("busy groups are preferred and topology caps apply", () => {
	const graph = Nebula.buildGraph([session({activity:Array.from({length:120},(_,i)=>action("repo"+(i%8),"folder"+i,i===119))})],config);
	assert.ok(graph.nodes.length<=9);
	assert.ok(graph.nodes.filter(n=>n.root).length<=3);
	assert.ok(graph.nodes.some(n=>n.label==="folder119"));
	assert.equal(new Set(graph.nodes.map(n=>n.id)).size,graph.nodes.length);
});

function canvas() {
	const ctx = {
		createRadialGradient(){return {addColorStop(){}};},
		measureText(text){return {width:String(text).length*6};}
	};
	return { isConnected:true, getContext(){return new Proxy(ctx,{get:(o,k)=>k in o?o[k]:()=>{},set:(o,k,v)=>(o[k]=v,true)});} };
}
test("canvas draws and reuses clusters; RAF stops and reduced motion stays static", () => {
	let id=0, pending=new Map(), reduced=false;
	global.document={createElement:canvas};
	global.matchMedia=()=>({matches:reduced});
	global.requestAnimationFrame=(cb)=>{pending.set(++id,cb);return id;};
	global.cancelAnimationFrame=(i)=>pending.delete(i);
	const renderer=new Nebula(canvas(),{width:560,height:340,density:30,fps:30});
	const graph=Nebula.buildGraph([session({activity:[action("repo1","src",true)]})],config);
	renderer.setGraph(graph);
	const ref=renderer.states.get(graph.nodes[0].id);
	renderer.start();renderer.start();
	assert.equal(pending.size,1);
	for(const [i,cb] of [...pending]) {pending.delete(i);cb(100);}
	assert.equal(pending.size,1);
	renderer.setGraph(graph);
	assert.equal(renderer.states.get(graph.nodes[0].id),ref);
	renderer.stop();
	assert.equal(pending.size,0);
	renderer.setGraph({nodes:[],links:[]});
	assert.equal(renderer.states.size,0);
	reduced=true;
	const staticRenderer=new Nebula(canvas(),{width:560,height:340});
	staticRenderer.setGraph(graph);staticRenderer.start();
	assert.equal(pending.size,0);
	assert.ok(staticRenderer.states.size>0);
	delete global.document;delete global.matchMedia;delete global.requestAnimationFrame;delete global.cancelAnimationFrame;
});
test("module retains old layouts and reports only observed metrics", () => {
	let m;
	vm.runInNewContext(fs.readFileSync(require.resolve("../MMM-terminalClaude.js"),"utf8"),{
		Module:{register(_,obj){m=obj;}}
	});
	m.config={...m.defaults};m.nebulaHistory=[];m.el={metrics:{innerHTML:""}};
	m.recordNebulaSample({sessions:[session({activity:[action("repo1","src",true),action("repo1","doc",false)],subagents:[{id:"a"}]}),session({status:"idle",id:"idle"})]});
	assert.deepEqual(Array.from(m.nebulaHistory[0]),[1,1,1]);
	m.updateNebulaMetrics();
	assert.ok(m.el.metrics.innerHTML.includes("Active subagents"));
	assert.equal(m.defaults.layout,"nebula");
	assert.equal(typeof m.renderHybrid,"function");
	assert.equal(typeof m.renderStar,"function");
	assert.equal(m.getScripts()[0],"terminal-nebula.js");
});
