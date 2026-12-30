/* 直流稳态仿真。导线节点由 netlist 提供，开关状态只影响求解，不修改接线和布局。 */
(function (global) {
  'use strict';
  const Net = global.CircuitNet;
  const parameters = {
    battery:  { key:'volts', label:'电压', unit:'V', initial:3, min:0.1, max:100 },
    bulb:     { key:'ohms', label:'灯丝电阻', unit:'Ω', initial:10, min:0.1, max:10000 },
    resistor: { key:'ohms', label:'电阻', unit:'Ω', initial:10, min:0.1, max:10000 },
    motor:    { key:'ohms', label:'等效电阻', unit:'Ω', initial:15, min:0.1, max:10000 },
    rheostat: { key:'ohms', label:'最大阻值', unit:'Ω', initial:20, min:0.1, max:10000 }
  };

  function value(c) {
    const spec = parameters[c.part];
    const x = c.props?.[spec.key];
    return Number.isFinite(x) && x >= spec.min && x <= spec.max ? x : spec.initial;
  }

  function resistance(c) {
    switch (c.part) {
      case 'switch': return c.props.closed ? 0 : Infinity;
      case 'voltmeter': return Infinity;
      case 'bulb': case 'resistor': case 'motor': return value(c);
      case 'rheostat': {
        const pct = c.props.pct ?? .5;
        return value(c) * (c.props.lowerRight ? 1 - pct : pct);
      }
      case 'led': return 60; // 正向压降 1.8 V 的分段线性教学模型
      default: return 0; // 电池内阻、电流表、保险丝
    }
  }

  // 带列主元的高斯消元。最后一列是常数项。
  function solve(rows) {
    const n = rows.length;
    for (let k = 0; k < n; k++) {
      let pivot = k;
      for (let i = k+1; i < n; i++) {
        if (Math.abs(rows[i][k]) > Math.abs(rows[pivot][k])) pivot = i;
      }
      [rows[k],rows[pivot]] = [rows[pivot],rows[k]];
      if (Math.abs(rows[k][k]) < 1e-14) return null;
      for (let i = k+1; i < n; i++) {
        if (!rows[i][k]) continue;
        const ratio = rows[i][k] / rows[k][k];
        for (let j = k; j <= n; j++) rows[i][j] -= ratio * rows[k][j];
      }
    }
    const x = new Float64Array(n);
    for (let i = n-1; i >= 0; i--) {
      let rhs = rows[i][n];
      for (let j = i+1; j < n; j++) rhs -= rows[i][j]*x[j];
      x[i] = rhs / rows[i][i];
    }
    return x.every(Number.isFinite) ? x : null;
  }

  // 每个独立回路单独选参考地。电流正向为 a → b，电源供电时支路电流为负。
  function solveIsland(nodes, branches) {
    const index = new Map(nodes.map((node,i) => [node,i-1]));
    const fixed = branches.filter(e => !e.r);
    const n = nodes.length - 1 + fixed.length;
    // 检查理想导体和电源形成的环。电压矛盾表示电源被短接或电源冲突。
    const graph = new Map(nodes.map(node => [node,[]]));
    for (const e of fixed) {
      graph.get(e.a).push([e.b,-e.emf,e]);
      graph.get(e.b).push([e.a,e.emf,e]);
    }
    let redundant = false;
    const offset = new Map();
    for (const start of nodes) {
      if (offset.has(start)) continue;
      offset.set(start,0);
      const queue = [[start,null]];
      for (const [a,prev] of queue) {
        for (const [b,delta,e] of graph.get(a)) {
          if (e === prev) continue;
          const v = offset.get(a)+delta;
          if (offset.has(b)) {
            if (Math.abs(offset.get(b)-v) > 1e-8) return '电源短路或电源电压冲突，请检查接线。';
            redundant = true;
          } else {
            offset.set(b,v);
            queue.push([b,e]);
          }
        }
      }
    }

    // 改进节点分析。零阻支路引入电流未知量，电流表无需通过极小压差反推电流。
    for (let pass = 0; pass < 24; pass++) {
      const m = Array.from({length:n}, () => new Float64Array(n+1));
      let aux = nodes.length-1;
      for (const e of branches) {
        const a = index.get(e.a), b = index.get(e.b);
        if (!e.r) {
          const k = e.k = aux++;
          if (a >= 0) { m[a][k]++; m[k][a]++; }
          if (b >= 0) { m[b][k]--; m[k][b]--; }
          // 仅有冗余理想并联路径时，用相同微小内阻确定分流。
          if (redundant) m[k][k] = -1e-7;
          m[k][n] = e.emf;
        } else {
          const g = e.off ? 1e-10 : 1/e.r;
          if (a >= 0) { m[a][a] += g; m[a][n] += g*e.emf; }
          if (b >= 0) { m[b][b] += g; m[b][n] -= g*e.emf; }
          if (a >= 0 && b >= 0) { m[a][b] -= g; m[b][a] -= g; }
        }
      }
      const x = solve(m);
      if (!x) break;
      for (const node of nodes) node.v = x[index.get(node)] ?? 0;
      let changed = false;
      for (const e of branches) {
        const u = e.a.v - e.b.v;
        if (e.c.part === 'led' && e.off !== (u <= 1.8 + 1e-8)) {
          e.off = !e.off;
          e.emf = e.off ? 0 : 1.8;
          changed = true;
        }
        e.current = e.r ? (e.off ? 0 : (u-e.emf)/e.r) : x[e.k];
      }
      if (!changed) return null;
    }
    return '本支路无法得到稳定读数，请检查接线。';
  }

  // 求同一节点内每根导线的电流。正号沿 w.a → w.b，与画布上的左右方向无关。
  // 对树形接线，端子电流守恒唯一确定各线电流。冗余闭环按每根导线同等微小电阻分流。
  // 以下辅助电位只用于分流，不改变元件端电压。
  function wireCurrents(state, netInfo, readings) {
    const groups = new Map(), currents = Object.create(null);
    for (const w of state.wires) {
      const a = Net.pinKey(w.a.c,w.a.p), b = Net.pinKey(w.b.c,w.b.p);
      const net = netInfo.netOf[a];
      if (!groups.has(net)) groups.set(net,[]);
      groups.get(net).push({id:w.id,a,b});
    }
    for (const [net,wires] of groups) {
      const index = new Map(net.members.map((k,i) => [k,i-1]));
      const n = net.members.length-1;
      const m = Array.from({length:n}, () => new Float64Array(n+1));
      for (const [key,k] of index) {
        if (k < 0) continue;
        const [id,pin] = key.split(':');
        m[k][n] = (pin === 'a' ? -1 : 1)*readings[id].i;
      }
      for (const wire of wires) {
        const a = index.get(wire.a), b = index.get(wire.b);
        if (a >= 0) m[a][a]++;
        if (b >= 0) m[b][b]++;
        if (a >= 0 && b >= 0) { m[a][b]--; m[b][a]--; }
      }
      const potential = solve(m);
      for (const {id,a,b} of wires) {
        const i = (potential[index.get(a)] ?? 0) - (potential[index.get(b)] ?? 0);
        currents[id] = Math.abs(i) < 1e-8 ? 0 : i;
      }
    }
    return currents;
  }

  function simulate(state, netInfo = Net.computeNets(state)) {
    const nodes = new Map(netInfo.nets.map(net => [net.id,{edges:[],v:0}]));
    const issues = [], readings = Object.create(null);
    const edges = state.components.map(c => {
      const [a,b] = Net.compEndpoints(state,netInfo,c).map(id => nodes.get(id));
      const e = { c,a,b,r:resistance(c),current:0,off:c.part === 'led',emf:c.part === 'battery' ? value(c) : 0 };
      if (Number.isFinite(e.r)) { a.edges.push(e); b.edges.push(e); }
      return e;
    });
    for (const start of nodes.values()) {
      if (start.island) continue;
      const island = {nodes:[start],branches:new Set()};
      start.island = island;
      for (const node of island.nodes) {
        for (const e of node.edges) {
          island.branches.add(e);
          const other = node === e.a ? e.b : e.a;
          if (!other.island) { other.island = island; island.nodes.push(other); }
        }
      }
      const branches = [...island.branches];
      const source = branches.find(e => e.c.part === 'battery');
      if (!source) continue;
      island.error = solveIsland(island.nodes,branches);
      if (island.error) issues.push({level:'error',comp:source.c.id,msg:island.error});
    }
    let powered = false;
    for (const {c,a,b,r,current} of edges) {
      const invalid = !!(a.island.error || b.island.error);
      const i = invalid || Math.abs(current) < 1e-8 ? 0 : current;
      const v = invalid || a.island !== b.island || Math.abs(a.v-b.v) < 1e-8 ? 0 : a.v-b.v;
      const result = readings[c.id] = {i,v,r,invalid};
      if (c.part === 'battery' && i < 0) powered = true;
      if (c.part === 'bulb') result.light = Math.min(1, Math.sqrt(Math.abs(i*v)/.9));
      if (c.part === 'led') result.light = Math.min(1, Math.max(0,i/.02));
      if (c.part === 'ammeter' || c.part === 'voltmeter') {
        const amp = c.part === 'ammeter';
        result.unit = amp ? 'A' : 'V';
        result.range = (amp ? 3 : 15) / (c.props.low ? 5 : 1);
        result.value = amp ? i : v;
        const fraction = result.value/result.range;
        result.angle = -22.5 + 67.5*Math.max(-1/3, Math.min(1,fraction));
        result.warning = fraction < 0 ? '反接' : fraction > 1+1e-8 ? '超量程' : '';
        if (result.warning) issues.push({level:'warn',comp:c.id,msg:result.warning === '反接'
          ? '电表反接，请交换正负端。' : '超出 '+result.range+' '+result.unit+' 量程。'});
      }
    }
    return {readings,issues,powered,wireCurrents:wireCurrents(state,netInfo,readings)};
  }
  // 用单调的非线性映射压缩量级差，方向由走线路径决定，限制高电流时的视觉速度。
  function flowSpeed(i) {
    i = Math.abs(i);
    return 255 * Math.pow(i/(.5+i), .82);
  }
  global.CircuitSim = {simulate,parameters,value,flowSpeed};
})(window);
