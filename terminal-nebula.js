/* A bounded, lightweight canvas renderer. All clusters/links come from TC_DATA;
 * particles are a visual encoding, not individual messages or token counts. */
(function (root) {
	"use strict";

	const PALETTE = ["#ff5898", "#c17aff", "#75e0f3", "#ff9d65", "#e7b6ff"];
	const KIND = {write:"#ffb04a",read:"#5aa9ff",exec:"#5be37d",net:"#c58bff",agent:"#ff6fae",other:"#9aa4b2",repo:"#e07a4f"};
	const TAU = Math.PI * 2;
	const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
	const hash = (s) => {
		let h = 2166136261;
		for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
		return h >>> 0;
	};
	const random = (seed) => () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 4294967296;
	};
	const short = (s, n) => String(s || "").length > n ? String(s).slice(0, n - 1) + "…" : String(s || "");

	function buildGraph(sessions, cfg) {
		const repos = new Map();
		function repo(key, name) {
			if (!repos.has(key)) repos.set(key, { key, name, live: false, groups: new Map() });
			return repos.get(key);
		}
		function add(r, key, label, action, running, kind, count) {
			if (!r.groups.has(key)) r.groups.set(key, { id: JSON.stringify([r.key, key]), label, action, running, kind, count: 0 });
			const g = r.groups.get(key);
			if (running && !g.running) { g.action = action; g.kind = kind; }
			g.running = g.running || running;
			g.count += count;
			r.live = r.live || running;
		}
		for (const s of sessions) {
			if (s.status !== "busy" && !s.subagents.length) continue;
			const main = repo(s.repo || s.id, s.repoName || s.name || s.project || "Claude");
			main.live = main.live || s.status === "busy";
			for (const a of s.activity) {
				const r = repo(a.repo || s.repo || s.id, a.repoName || s.repoName || s.name);
				const group = a.group || a.tool || "tools";
				add(r, "group:" + group, group === "." ? "repo files" : group.split("/").filter(Boolean).pop() || group,
					[a.tool, a.target].filter(Boolean).join(" · "), !!a.running, a.kind, a.count || 1);
			}
			for (const a of s.subagents) {
				const c = a.current || {};
				add(main, JSON.stringify(["agent", s.id, a.id]), a.type || "agent",
					[c.tool, c.target || a.description].filter(Boolean).join(" · "), true, "agent", 1);
			}
		}

		const nodes = [], links = [];
		const limit = clamp(Math.floor(Number(cfg.maxRepos) || 3), 1, 3);
		const groups = clamp(Math.floor(Number(cfg.maxGroups) || 6), 1, 7);
		const selected = [...repos.values()].sort((a, b) => Number(b.live) - Number(a.live)).slice(0, limit);
		// Reserve space for each chosen repo before adding folders/agents.
		for (const r of selected) nodes.push({ id: JSON.stringify(["repo", r.key]), label: r.name,
			action: r.live ? "Claude Code active" : "Recent activity", running: r.live, kind: "repo", root: true, count: 1 });
		const queues = selected.map(r => [...r.groups.values()].sort((a,b) => Number(b.running) - Number(a.running) || Number(b.kind === "agent") - Number(a.kind === "agent")).slice(0, groups));
		for (let i = 0; i < groups && nodes.length < 9; i++) {
			selected.forEach((r, ri) => {
				const g = queues[ri][i];
				if (!g || nodes.length >= 9) return;
				nodes.push(g);
				links.push({ from: JSON.stringify(["repo", r.key]), to: g.id, running: g.running });
			});
		}
		return { nodes, links };
	}

	function particles(id, count) {
		const rng = random(hash(id));
		const result = [];
		for (let i = 0; i < count; i++) {
			const a = rng() * TAU, z = rng() * 2 - 1, r = Math.pow(rng(), 0.38);
			const xy = Math.sqrt(1 - z * z);
			result.push({ x: Math.cos(a) * xy * r, y: Math.sin(a) * xy * r, z: z * r,
				phase: rng() * TAU, size: 0.55 + rng() * 1.4, color: Math.floor(rng() * PALETTE.length) });
		}
		// Deterministic near-neighbour mesh; no per-frame all-pairs calculation.
		const edges = [];
		for (let i = 0; i < result.length; i++) {
			const p = result[i];
			const nearest = result.slice(0, i).map((q, j) => ({ j, d: (p.x-q.x)**2 + (p.y-q.y)**2 + (p.z-q.z)**2 }))
				.sort((a,b) => a.d-b.d).slice(0, 3);
			for (const q of nearest) if (q.d < 0.38) edges.push([i, q.j]);
		}
		return { points: result, edges };
	}

	const LABEL_FONT = "11px monospace";
	const LABEL_HEIGHT = 27;
	const LABEL_GAP = 4;

	// Give each box ({x, y, w}, preferred position) the nearest free spot inside W x H.
	// Earlier boxes keep their place; if nothing is free, the least-overlapping spot wins.
	function placeLabels(boxes, W, H) {
		const h = LABEL_HEIGHT, gap = LABEL_GAP, placed = [];
		for (const box of boxes) {
			const maxX = Math.max(4, W - box.w - 4), maxY = Math.max(4, H - h - 4);
			const px = clamp(box.x, 4, maxX), py = clamp(box.y, 4, maxY);
			const xs = [px, 4, maxX], ys = [py, 4, maxY];
			for (const o of placed) {
				xs.push(o.x - box.w - gap, o.x + o.w + gap);
				ys.push(o.y - h - gap, o.y + h + gap);
			}
			let best = null;
			for (const x of xs) {
				if (x < 4 || x > maxX) continue;
				for (const y of ys) {
					if (y < 4 || y > maxY) continue;
					let overlap = 0;
					for (const o of placed) {
						const ox = Math.min(x + box.w, o.x + o.w) - Math.max(x, o.x) + gap;
						const oy = Math.min(y, o.y) + h - Math.max(y, o.y) + gap;
						if (ox > 0.01 && oy > 0.01) overlap += ox * oy;
					}
					const distance = Math.hypot(x - px, y - py);
					if (!best || overlap < best.overlap || (overlap === best.overlap && distance < best.distance)) {
						best = { x, y, w: box.w, overlap, distance };
					}
				}
			}
			placed.push(best);
		}
		return placed.map(({ x, y, w }) => ({ x, y, w }));
	}

	class TerminalClaudeNebula {
		constructor(canvas, options) {
			this.canvas = canvas;
			this.ctx = canvas.getContext("2d");
			this.width = options.width;
			this.height = options.height;
			this.fps = clamp(Number(options.fps) || 30, 10, 60);
			this.density = clamp(Number(options.density) || 100, 24, 150);
			this.reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
			this.states = new Map();
			this.links = [];
			this.running = false;
			this.lastFrame = -Infinity;
			this.frame = null;
			const dpr = Math.min(1.5, globalThis.devicePixelRatio || 1);
			canvas.width = Math.round(this.width * dpr);
			canvas.height = Math.round(this.height * dpr);
			this.ctx.setTransform(canvas.width / this.width, 0, 0, canvas.height / this.height, 0, 0);
			this.sprites = PALETTE.map((color) => {
				const sprite = document.createElement("canvas");
				sprite.width = sprite.height = 32;
				const ctx = sprite.getContext("2d");
				const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
				g.addColorStop(0, "#ffffff");
				g.addColorStop(0.13, color);
				g.addColorStop(0.38, color + "50");
				g.addColorStop(1, color + "00");
				ctx.fillStyle = g;
				ctx.fillRect(0, 0, 32, 32);
				return sprite;
			});
			this.paint = this.paint.bind(this);
		}

		setGraph(graph) {
			const n = graph.nodes.length;
			const W = this.width, H = this.height;
			const unit = Math.min(W, H);
			const margin = Math.min(40, unit * 0.1);
			const root = n > 2 && graph.nodes.filter(x => x.root).length === 1;
			const radius = n === 1 ? unit * 0.30 : Math.min(unit * 0.25, Math.sqrt(W * H / Math.max(1, n)) * 0.38);
			for (const state of this.states.values()) state.present = false;
			graph.nodes.forEach((node, i) => {
				let tx, ty;
				if (n === 1 || (root && i === 0)) { tx = W / 2; ty = H / 2; }
				else if (n === 2) {
					const horizontal = W >= H;
					tx = horizontal ? W * (i ? 0.73 : 0.27) : W / 2;
					ty = horizontal ? H / 2 : H * (i ? 0.73 : 0.27);
				} else {
					const a = -Math.PI / 2 + TAU * (i - Number(root)) / (n - Number(root));
					tx = W / 2 + Math.cos(a) * Math.max(0, W / 2 - radius - margin);
					ty = H / 2 + Math.sin(a) * Math.max(0, H / 2 - radius - margin);
				}
				let st = this.states.get(node.id);
				if (!st) {
					st = { ...particles(node.id, this.density), x: tx, y: ty,
						opacity: 0, seed: hash(node.id) / 4294967296, present: true };
					this.states.set(node.id, st);
				}
				Object.assign(st, { node, tx, ty, radius: radius * (node.root ? 1.12 : 0.91), present: true });
			});
			this.layoutLabels();
			this.links = graph.links;
			// Remove stale clusters once faded; strict cap even during rapid topology churn.
			for (const [id, st] of this.states) if (!st.present && this.states.size > 18) this.states.delete(id);
			if (this.reduced || !this.running) this.draw(performance.now(), true);
		}

		// Labels are placed from the clouds' resting positions, not their drifting ones,
		// so they stay still and apart until the activity itself changes.
		layoutLabels() {
			const c = this.ctx, W = this.width, H = this.height;
			c.font = LABEL_FONT;
			const states = [...this.states.values()].filter(st => st.present);
			const boxes = states.map((st) => {
				st.label = short(st.node.label, 22);
				st.detail = short(st.node.action, 32);
				const w = Math.min(W - 8, Math.max(c.measureText(st.label).width + 20, c.measureText(st.detail).width + 14));
				return { x: st.tx - w / 2, y: st.ty + st.radius * 0.59, w };
			});
			placeLabels(boxes, W, H).forEach((spot, i) => {
				const st = states[i];
				st.labelTarget = spot;
				if (!st.labelPos) st.labelPos = { x: spot.x, y: spot.y };
			});
		}

		start() {
			if (this.running || this.reduced) return;
			this.running = true;
			this.frame = requestAnimationFrame(this.paint);
		}

		stop() {
			this.running = false;
			if (this.frame !== null) cancelAnimationFrame(this.frame);
			this.frame = null;
		}

		paint(ts) {
			this.frame = null;
			if (!this.running || !this.canvas.isConnected) { this.stop(); return; }
			if (ts - this.lastFrame >= 1000 / this.fps - 1) {
				this.draw(ts, false);
				this.lastFrame = ts;
			}
			this.frame = requestAnimationFrame(this.paint);
		}

		draw(ts, snap) {
			const c = this.ctx, W = this.width, H = this.height;
			const t = this.reduced ? 0 : ts / 1000;
			c.clearRect(0, 0, W, H);
			const visible = [];
			for (const [id, st] of this.states) {
				const ease = snap ? 1 : 0.085;
				st.opacity += ((st.present ? 1 : 0) - st.opacity) * ease;
				if (!st.present && st.opacity < 0.025) { this.states.delete(id); continue; }
				st.x += (st.tx - st.x) * ease;
				st.y += (st.ty - st.y) * ease;
				const phase = st.seed * TAU;
				const speed = st.node.running ? 1 : 0.4;
				const theta = t * 0.24 * speed + phase;
				const ct = Math.cos(theta), sn = Math.sin(theta);
				const pulse = 1 + 0.09 * Math.sin(t * 1.8 * speed + phase);
				const tilt = Math.sin(theta * 0.55) * 0.7;
				const cs = Math.cos(tilt), ss = Math.sin(tilt);
				const x = st.x + Math.sin(t * 0.65 + phase) * st.radius * 0.10;
				const y = st.y + Math.cos(t * 0.54 + phase) * st.radius * 0.08;
				st.cx = x; st.cy = y;
				st.projected = st.points.map(p => {
					const z = p.x * sn + p.z * ct;
					const px = p.x * ct - p.z * sn;
					const perspective = 1 / (1.15 - z * 0.25);
					const wave = 1 + 0.16 * Math.sin(t * speed * 1.3 + p.phase);
					const xx = px * st.radius * pulse * wave * perspective * 1.38;
					const yy = (p.y + z * 0.35) * st.radius * pulse * wave * perspective * 0.78;
					return { x: x + xx * cs - yy * ss,
						y: y + xx * ss + yy * cs,
						z, color: p.color, size: p.size * perspective };
				});
				visible.push(st);
			}

			c.save();
			c.globalCompositeOperation = "lighter";
			// Many fine curved strands connect observed repo/group relationships.
			// Moving highlights denote a currently running tool/agent, not IPC.
			for (const link of this.links) {
				const a = this.states.get(link.from), b = this.states.get(link.to);
				if (!a || !b || !a.projected || !b.projected) continue;
				const rng = random(hash(link.from + link.to));
				const distance = Math.hypot(a.cx - b.cx, a.cy - b.cy);
				for (let i = 0; i < 42; i++) {
					const p = a.projected[Math.floor(rng() * a.projected.length)];
					const q = b.projected[Math.floor(rng() * b.projected.length)];
					const bend = (rng() - 0.5) * distance * 0.32;
					const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
					c.globalAlpha = Math.min(a.opacity, b.opacity) * (link.running ? 0.11 : 0.035);
					c.strokeStyle = i % 3 === 0 ? "#ffc8af" : i % 3 === 1 ? "#c9ecff" : "#c99af5";
					c.lineWidth = 0.55;
					c.beginPath(); c.moveTo(p.x, p.y); c.quadraticCurveTo(mx + bend, my - bend * 0.6, q.x, q.y); c.stroke();
					if (link.running && i % 4 === 0 && !this.reduced) {
						const u = (t * 0.55 + i * 0.137) % 1, v = 1 - u;
						c.globalAlpha = 0.72;
						const px = v*v*p.x + 2*v*u*(mx+bend) + u*u*q.x;
						const py = v*v*p.y + 2*v*u*(my-bend*0.6) + u*u*q.y;
						c.drawImage(this.sprites[i % PALETTE.length], px-4, py-4, 8, 8);
					}
				}
			}

			for (const st of visible) {
				const alpha = st.opacity * (st.node.running ? 1 : 0.55);
				const r = st.radius;
				for (let i = 0; i < 5; i++) {
					const a = t * 0.4 + st.seed * TAU + i * TAU / 5;
					const x = st.cx + Math.cos(a) * r * 0.42, y = st.cy + Math.sin(a) * r * 0.28;
					const g = c.createRadialGradient(x, y, 0, x, y, r * 0.94);
					g.addColorStop(0, PALETTE[(i + Math.floor(st.seed * 5)) % 5] + "48");
					g.addColorStop(0.5, PALETTE[(i + 1) % 5] + "1e"); g.addColorStop(1, "#00000000");
					c.fillStyle = g; c.globalAlpha = alpha;
					c.fillRect(x-r, y-r, r*2, r*2);
				}
				for (const [i,j] of st.edges) {
					const p = st.projected[i], q = st.projected[j];
					c.strokeStyle = PALETTE[p.color];
					c.globalAlpha = alpha * 0.20;
					c.lineWidth = 0.65;
					c.beginPath(); c.moveTo(p.x,p.y); c.lineTo(q.x,q.y); c.stroke();
				}
				for (const p of st.projected) {
					const size = 4 + p.size * 5;
					c.globalAlpha = alpha * (0.25 + (p.z + 1) * 0.20);
					c.drawImage(this.sprites[p.color], p.x-size/2,p.y-size/2,size,size);
				}
			}
			c.restore();

			// Crisp, subdued labels above the luminous mesh; text stays readable
			// independently of the particle palette.
			c.font = LABEL_FONT;
			c.textBaseline = "middle";
			for (const st of visible) {
				// A finished cluster's spot may already be taken, so drop its label at once
				if (!st.present) continue;
				const { label, detail } = st, box = st.labelTarget.w;
				const ease = snap ? 1 : 0.16;
				st.labelPos.x += (st.labelTarget.x - st.labelPos.x) * ease;
				st.labelPos.y += (st.labelTarget.y - st.labelPos.y) * ease;
				const { x, y } = st.labelPos;
				c.globalAlpha = st.opacity;
				c.fillStyle = "rgba(12,10,19,0.2)"; c.fillRect(x,y,box,27);
				c.fillStyle = st.node.running ? (KIND[st.node.kind] || KIND.other) : "#777";
				c.fillRect(x,y,2,27);
				c.save();
				c.beginPath(); c.rect(x+5,y,box-8,27); c.clip();
				c.fillStyle = "#f4e7ef"; c.fillText(label,x+7,y+8);
				c.fillStyle = "#a8a4b6"; c.fillText(detail,x+7,y+20);
				c.restore();
			}
			c.globalAlpha = 1;
		}
	}

	root.TerminalClaudeNebula = TerminalClaudeNebula;
	TerminalClaudeNebula.buildGraph = buildGraph;
	TerminalClaudeNebula.placeLabels = placeLabels;
	if (typeof module !== "undefined" && module.exports) module.exports = TerminalClaudeNebula;
})(typeof window !== "undefined" ? window : globalThis);
