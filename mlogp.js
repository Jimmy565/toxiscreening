/**
 * ToxiScreen MLOGP implementation.
 *
 * This is a lightweight, dependency-free implementation of the Moriguchi
 * octanol/water logP equation (Moriguchi et al., 1992; Moriguchi et al., 1994)
 * from a SMILES string. It builds a small molecular graph, perceives rings and
 * aromatic systems, derives the thirteen MLOGP descriptors, and applies the
 * published coefficients:
 *
 *   logP = -1.041
 *        + 1.244 * CX^0.6 - 1.017 * NO^0.9 + 0.406 * PRX
 *        - 0.145 * UB^0.8 + 0.511 * HB + 0.268 * POL
 *        - 2.215 * AMP + 0.912 * ALK - 0.392 * RNG
 *        - 3.684 * QN + 0.474 * NO2 + 1.582 * NCS + 0.773 * BLM
 *
 * The parser covers organic and bracket atoms, branches, ring closures,
 * charges, and both aromatic and Kekulé encodings. It is intentionally small:
 * unusual elements and SMILES features outside that subset return null rather
 * than a silently unreliable estimate. Salts are reduced to their largest
 * component before calculation.
 *
 * This is a ToxiScreen implementation of the published equation, not an
 * official SwissADME MLOGP engine output or an experimental measurement.
 */

'use strict';

const ORGANIC_TWO = new Set(['Cl', 'Br']);
const ELEMENT_RE = /^(\d+)?([A-Z][a-z]?|[a-z])/;
const SUPPORTED_ELEMENTS = new Set(['C', 'N', 'O', 'S', 'P', 'F', 'Cl', 'Br', 'I', 'H']);

function parseBracketAtom(inner) {
  const match = inner.match(ELEMENT_RE);
  if (!match) return null;
  const symbolRaw = match[2];
  const aromatic = /^[a-z]/.test(symbolRaw);
  const element = symbolRaw[0].toUpperCase() + symbolRaw.slice(1);
  let charge = 0;
  const chargeMatches = inner.match(/([+-])(\d*)/g) || [];
  for (const chunk of chargeMatches) {
    const sign = chunk[0] === '+' ? 1 : -1;
    const count = chunk.length > 1 ? Number(chunk.slice(1)) : 1;
    charge += sign * (Number.isFinite(count) && count > 0 ? count : 1);
  }
  let hCount = 0;
  const hMatch = inner.match(/H(\d*)/);
  if (hMatch) hCount = hMatch[1] ? Number(hMatch[1]) : 1;
  return { element, aromatic, charge, hCount, bracket: true };
}

function parseOrganicAtom(symbol) {
  const aromatic = /^[a-z]$/.test(symbol);
  const element = symbol[0].toUpperCase() + symbol.slice(1);
  return { element, aromatic, charge: 0, hCount: 0, bracket: false };
}

function defaultBond(a, b) {
  return a && b && a.aromatic && b.aromatic ? 'aromatic' : 'single';
}

function bondOrder(bond) {
  if (!bond) return 1;
  switch (bond.order) {
    case 'double': return 2;
    case 'triple': return 3;
    case 'aromatic': return 1.5;
    default: return 1;
  }
}

function parseSmiles(smiles) {
  if (typeof smiles !== 'string' || !smiles.trim()) return null;
  const atoms = [];
  const bonds = [];
  const ringOpen = new Map();
  let current = null;
  const branchStack = [];
  let pending = null;
  let i = 0;

  const addBond = (a, b, order) => {
    if (!a || !b) return;
    const bond = { a: a.index, b: b.index, order };
    bonds.push(bond);
    a.neighbors.push({ atom: b.index, bond: bonds.length - 1 });
    b.neighbors.push({ atom: a.index, bond: bonds.length - 1 });
  };

  while (i < smiles.length) {
    const ch = smiles[i];
    if (ch === '(') { branchStack.push(current); i += 1; continue; }
    if (ch === ')') { current = branchStack.pop() ?? null; i += 1; continue; }
    if (ch === '.') { current = null; i += 1; continue; }
    if ('-=/\\#$:'.includes(ch)) {
      pending = ch === '=' ? 'double' : ch === '#' ? 'triple' : ch === ':' ? 'aromatic' : 'single';
      i += 1;
      continue;
    }
    if (ch === '@') {
      // Chiral markers inside brackets are part of the bracket atom. A stray
      // marker outside a bracket is not meaningful for this graph model.
      i += 1;
      if (smiles[i] === '@') i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || ch === '%') {
      let key;
      if (ch === '%') { key = smiles.slice(i + 1, i + 3); i += 3; }
      else { key = ch; i += 1; }
      if (ringOpen.has(key)) {
        const open = ringOpen.get(key);
        ringOpen.delete(key);
        addBond(open.atom, current, pending || open.bond || defaultBond(open.atom, current));
      } else {
        ringOpen.set(key, { atom: current, bond: pending });
      }
      pending = null;
      continue;
    }

    let atom;
    if (ch === '[') {
      const end = smiles.indexOf(']', i);
      if (end < 0) break;
      atom = parseBracketAtom(smiles.slice(i + 1, end));
      i = end + 1;
    } else {
      const two = smiles.slice(i, i + 2);
      const symbol = ORGANIC_TWO.has(two) ? two : ch;
      atom = parseOrganicAtom(symbol);
      i += symbol.length;
    }
    if (!atom) break;
    atom.index = atoms.length;
    atom.neighbors = [];
    atoms.push(atom);
    if (current) addBond(current, atom, pending || defaultBond(current, atom));
    current = atom;
    pending = null;
  }

  return { atoms, bonds };
}

function findRings(graph) {
  const { atoms, bonds } = graph;
  const rings = new Map();
  for (let bi = 0; bi < bonds.length; bi += 1) {
    const bond = bonds[bi];
    const start = bond.a;
    const goal = bond.b;
    const prev = new Map([[start, -1]]);
    const queue = [start];
    let found = false;
    while (queue.length && !found) {
      const node = queue.shift();
      for (const edge of atoms[node].neighbors) {
        if (edge.bond === bi) continue;
        if (prev.has(edge.atom)) continue;
        prev.set(edge.atom, node);
        if (edge.atom === goal) { found = true; break; }
        queue.push(edge.atom);
      }
    }
    if (!found) continue;
    const path = [];
    let node = goal;
    while (node !== -1 && node !== undefined) {
      path.push(node);
      node = prev.get(node);
    }
    path.reverse();
    if (path.length < 3 || path.length > 12) continue;
    const key = [...path].sort((a, b) => a - b).join(',');
    rings.set(key, path);
  }
  return [...rings.values()];
}

function ringSystems(rings) {
  const parent = rings.map((_, index) => index);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const atomOwner = new Map();
  rings.forEach((ring, index) => {
    for (const atom of ring) {
      if (atomOwner.has(atom)) union(index, atomOwner.get(atom));
      else atomOwner.set(atom, index);
    }
  });
  const groups = new Map();
  rings.forEach((ring, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(ring);
  });
  return [...groups.values()];
}

function perceiveAromaticity(graph, rings) {
  const { atoms, bonds } = graph;
  const aromatic = new Set(
    atoms.map((atom, index) => (atom.aromatic ? index : -1)).filter((index) => index >= 0),
  );
  const bondByPair = new Map();
  for (const bond of bonds) {
    bondByPair.set(`${Math.min(bond.a, bond.b)}-${Math.max(bond.a, bond.b)}`, bond);
  }
  const ringDoubleBonds = (ring) => {
    let count = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const bond = bondByPair.get(`${Math.min(a, b)}-${Math.max(a, b)}`);
      if (bond && bond.order === 'double') count += 1;
    }
    return count;
  };
  for (const ring of rings) {
    const allowed = ring.every((index) => ['C', 'N', 'O', 'S'].includes(atoms[index].element));
    if (!allowed) continue;
    if (ringDoubleBonds(ring) >= Math.floor(ring.length / 2)) {
      for (const index of ring) aromatic.add(index);
    }
  }
  for (const group of ringSystems(rings)) {
    const atomSet = new Set(group.flat());
    const allowed = [...atomSet].every((index) => ['C', 'N', 'O', 'S'].includes(atoms[index].element));
    if (!allowed) continue;
    let doubleBonds = 0;
    for (const bond of bonds) {
      if (bond.order === 'double' && atomSet.has(bond.a) && atomSet.has(bond.b)) doubleBonds += 1;
    }
    if (doubleBonds >= Math.floor(atomSet.size / 2)) {
      for (const index of atomSet) aromatic.add(index);
    }
  }
  return aromatic;
}

function neighborsOf(graph, atomIndex) {
  return graph.atoms[atomIndex].neighbors.map((edge) => ({
    atom: graph.atoms[edge.atom],
    index: edge.atom,
    bond: graph.bonds[edge.bond],
    order: bondOrder(graph.bonds[edge.bond]),
  }));
}

function isNitroGroup(graph, atomIndex) {
  const atom = graph.atoms[atomIndex];
  if (atom.element !== 'N') return false;
  const oxygenNeighbors = neighborsOf(graph, atomIndex).filter((n) => n.atom.element === 'O');
  return oxygenNeighbors.length >= 2;
}

function mlogpDescriptors(smiles) {
  const graph = parseSmiles(smiles);
  if (!graph || !graph.atoms.length) return null;
  if (graph.atoms.some((atom) => !SUPPORTED_ELEMENTS.has(atom.element))) return null;

  const { atoms, bonds } = graph;
  const rings = findRings(graph);
  const aromatic = perceiveAromaticity(graph, rings);
  const aromaticComponents = new Map();
  for (let i = 0; i < atoms.length; i += 1) {
    if (!aromatic.has(i)) continue;
    const seen = new Set([i]);
    const queue = [i];
    while (queue.length) {
      const node = queue.shift();
      for (const n of neighborsOf(graph, node)) {
        if (aromatic.has(n.index) && !seen.has(n.index)) {
          seen.add(n.index);
          queue.push(n.index);
        }
      }
    }
    const root = Math.min(...seen);
    if (!aromaticComponents.has(root)) {
      for (const index of seen) aromaticComponents.set(index, root);
    }
  }

  const heavyAtoms = atoms.filter((atom) => atom.element !== 'H');
  if (!heavyAtoms.length) return null;
  const counts = {};
  for (const atom of heavyAtoms) counts[atom.element] = (counts[atom.element] || 0) + 1;
  const CX = (counts.C || 0)
    + (counts.Cl || 0)
    + 0.5 * (counts.F || 0)
    + 1.5 * (counts.Br || 0)
    + 2 * (counts.I || 0);
  const NO = (counts.N || 0) + (counts.O || 0);

  // Unsaturation: aromatic ring systems contribute floor(atomCount / 2).
  let UB = 0;
  const aromaticRoots = new Set(aromaticComponents.values());
  for (const root of aromaticRoots) {
    const size = [...aromaticComponents.values()].filter((value) => value === root).length;
    UB += Math.floor(size / 2);
  }
  const nitroAtoms = new Set();
  for (let i = 0; i < atoms.length; i += 1) {
    if (isNitroGroup(graph, i)) {
      nitroAtoms.add(i);
      for (const n of neighborsOf(graph, i)) {
        if (n.atom.element === 'O') nitroAtoms.add(n.index);
      }
    }
  }
  for (const bond of bonds) {
    if (bond.order === 'triple') {
      UB += 2;
    } else if (bond.order === 'double') {
      const bothAromatic = aromatic.has(bond.a) && aromatic.has(bond.b);
      const inNitro = nitroAtoms.has(bond.a) && nitroAtoms.has(bond.b);
      if (!bothAromatic && !inNitro) UB += 1;
    } else if (bond.order === 'single') {
      // N-oxide semi-polar bond.
      const a = atoms[bond.a];
      const b = atoms[bond.b];
      if ((a.element === 'N' && b.element === 'O' && a.charge > 0 && b.charge < 0)
        || (b.element === 'N' && a.element === 'O' && b.charge > 0 && a.charge < 0)) {
        UB += 1;
      }
    }
  }

  // Proximity of N/O pairs.
  let PRX = 0;
  const hetero = atoms.map((atom, index) => (atom.element === 'N' || atom.element === 'O' ? index : null)).filter((x) => x !== null);
  const heteroSet = new Set(hetero);
  const pairSeen = new Set();
  const addPair = (a, b, value) => {
    const key = `${Math.min(a, b)}-${Math.max(a, b)}`;
    if (pairSeen.has(key)) return;
    pairSeen.add(key);
    PRX += value;
  };
  for (const index of hetero) {
    for (const n of neighborsOf(graph, index)) {
      if (heteroSet.has(n.index)) addPair(index, n.index, 2);
      for (const nn of neighborsOf(graph, n.index)) {
        if (nn.index !== index && heteroSet.has(nn.index) && ['C', 'S', 'P'].includes(n.atom.element)) {
          addPair(index, nn.index, 1);
        }
      }
    }
  }
  // Correction for carboxamide and sulfonamide.
  for (let i = 0; i < atoms.length; i += 1) {
    const atom = atoms[i];
    if (atom.element !== 'C' && atom.element !== 'S') continue;
    const oxygen = neighborsOf(graph, i).filter((n) => n.atom.element === 'O' && n.order >= 2).length;
    const nitrogen = neighborsOf(graph, i).filter((n) => n.atom.element === 'N').length;
    if (atom.element === 'C' && oxygen >= 1 && nitrogen >= 1) PRX -= 1;
    if (atom.element === 'S' && oxygen >= 1 && nitrogen >= 1) PRX -= 1;
  }
  PRX = Math.max(0, PRX);

  const isAmideNitrogen = (index) => {
    if (atoms[index].element !== 'N') return false;
    return neighborsOf(graph, index).some((n) => n.atom.element === 'C'
      && n.order === 1
      && neighborsOf(graph, n.index).some((nn) => nn.atom.element === 'O' && nn.order >= 2));
  };

  // POL: aromatic polar substituents (cap 4). Direct heteroatoms count;
  // carbon substituents count when they carry two or more heteroatoms
  // (carboxyl, ester, amide, nitro, ...). This follows the published
  // descriptor, which counts aromatic polar substituents such as -OH, -OR,
  // -COOH and -CONH2 and excludes alkyl/alkenyl groups.
  let POL = 0;
  const polarElements = new Set(['N', 'O', 'S']);
  for (let i = 0; i < atoms.length; i += 1) {
    if (!aromatic.has(i)) continue;
    for (const n of neighborsOf(graph, i)) {
      if (aromatic.has(n.index)) continue;
      if (polarElements.has(n.atom.element)) {
        POL += 1;
        continue;
      }
      if (n.atom.element === 'C') {
        const heteroNeighbors = neighborsOf(graph, n.index)
          .filter((nn) => nn.index !== i && polarElements.has(nn.atom.element)).length;
        if (heteroNeighbors >= 2) POL += 1;
      }
    }
  }
  POL = Math.min(4, POL);

  // HB: intramolecular hydrogen bond (ortho donor/acceptor on an aromatic ring).
  const isDonor = (index) => {
    const atom = atoms[index];
    if (atom.hCount > 0) return true;
    const ns = neighborsOf(graph, index);
    if (atom.element === 'O' && atom.charge === 0 && !aromatic.has(index) && ns.length === 1 && ns[0].order === 1) return true;
    if (atom.element === 'N' && atom.charge === 0 && !aromatic.has(index) && ns.length <= 2 && ns.every((n) => n.order < 2)) return true;
    return false;
  };
  const isCarbonylOxygen = (index) => atoms[index].element === 'O'
    && neighborsOf(graph, index).some((n) => n.order >= 2 && ['C', 'S', 'P'].includes(n.atom.element));
  const isAmineNitrogen = (index) => {
    const atom = atoms[index];
    if (atom.element !== 'N' || atom.charge > 0 || isAmideNitrogen(index)) return false;
    return neighborsOf(graph, index).every((n) => n.order < 2 || n.atom.element !== 'C');
  };
  const isAcceptor = (index) => isCarbonylOxygen(index) || isAmineNitrogen(index);
  let HB = 0;
  for (const group of ringSystems(rings)) {
    const ringAtoms = new Set(group.flat());
    if (![...ringAtoms].some((index) => aromatic.has(index))) continue;
    const substituents = [];
    for (const index of ringAtoms) {
      if (!aromatic.has(index)) continue;
      for (const n of neighborsOf(graph, index)) {
        if (ringAtoms.has(n.index)) continue;
        substituents.push({ ringAtom: index, root: n.index });
      }
    }
    for (let a = 0; a < substituents.length; a += 1) {
      for (let b = a + 1; b < substituents.length; b += 1) {
        const sa = substituents[a];
        const sb = substituents[b];
        if (sa.ringAtom === sb.ringAtom) continue;
        const adjacent = neighborsOf(graph, sa.ringAtom).some((n) => n.index === sb.ringAtom);
        if (!adjacent) continue;
        const donorA = isDonor(sa.root);
        const donorB = isDonor(sb.root);
        const acceptorA = isAcceptor(sa.root) || neighborsOf(graph, sa.root).some((n) => isAcceptor(n.index));
        const acceptorB = isAcceptor(sb.root) || neighborsOf(graph, sb.root).some((n) => isAcceptor(n.index));
        if ((donorA && acceptorB) || (donorB && acceptorA)) { HB = 1; break; }
      }
      if (HB) break;
    }
    if (HB) break;
    // 8-hydroxyquinoline / 8-aminoquinoline: ring N adjacent to C-OH/NH2.
    for (const index of ringAtoms) {
      if (atoms[index].element !== 'N' || !aromatic.has(index)) continue;
      for (const n of neighborsOf(graph, index)) {
        if (!ringAtoms.has(n.index) || atoms[n.index].element !== 'C') continue;
        for (const sub of neighborsOf(graph, n.index)) {
          if (ringAtoms.has(sub.index)) continue;
          if (isDonor(sub.index)) { HB = 1; break; }
        }
        if (HB) break;
      }
      if (HB) break;
    }
    if (HB) break;
  }

  const isCarboxylCarbon = (index) => {
    const oxygenNeighbors = neighborsOf(graph, index).filter((n) => n.atom.element === 'O');
    const hasDoubleO = oxygenNeighbors.some((n) => n.order >= 2);
    const hasAcidicO = oxygenNeighbors.some((n) => {
      if (n.order !== 1) return false;
      if (n.atom.charge < 0) return true;
      return neighborsOf(graph, n.index).filter((nn) => nn.atom.element !== 'H').length === 1;
    });
    return hasDoubleO && hasAcidicO;
  };

  // AMP: alpha-amino acid = 1, aromatic amino/carboxylic acid = 0.5.
  let AMP = 0;
  for (let i = 0; i < atoms.length; i += 1) {
    const atom = atoms[i];
    if (atom.element !== 'C' || aromatic.has(i)) continue;
    const ns = neighborsOf(graph, i);
    const nNeighbor = ns.find((n) => n.atom.element === 'N'
      && n.order === 1
      && n.atom.charge <= 0
      && !(neighborsOf(graph, n.index).some((nn) => nn.atom.element === 'C'
        && nn.order >= 2
        && neighborsOf(graph, nn.index).some((ooo) => ooo.atom.element === 'O'))));
    const cNeighbor = ns.find((n) => n.atom.element === 'C' && n.order === 1 && isCarboxylCarbon(n.index));
    if (nNeighbor && cNeighbor) { AMP = 1; break; }
  }
  if (!AMP) {
    for (const group of ringSystems(rings)) {
      const ringAtoms = new Set(group.flat());
      if (![...ringAtoms].some((index) => aromatic.has(index))) continue;
      let hasAmino = false;
      let hasCarboxyl = false;
      let hasRingN = false;
      for (const index of ringAtoms) {
        if (atoms[index].element === 'N' && aromatic.has(index)) hasRingN = true;
        for (const n of neighborsOf(graph, index)) {
          if (ringAtoms.has(n.index)) continue;
          if (n.atom.element === 'N' && isDonor(n.index)) hasAmino = true;
          if (n.atom.element === 'C' && isCarboxylCarbon(n.index)) hasCarboxyl = true;
        }
      }
      if (hasCarboxyl && hasAmino && !hasRingN) { AMP = 0.5; break; }
      if (hasCarboxyl && hasRingN) { AMP = 0.5; break; }
    }
  }

  // ALK: whole-molecule hydrocarbon with 0 or 1 double bond (including
  // cycloalkanes). Aromatic bonds are not counted as double bonds, so benzene
  // and other aromatic hydrocarbons qualify. Kekulé ring double bonds are
  // skipped because both atoms are aromatic.
  const hasOnlyCH = heavyAtoms.every((atom) => atom.element === 'C');
  const hasTripleBond = bonds.some((bond) => bond.order === 'triple');
  const nonAromaticDoubleBonds = bonds.filter((bond) => bond.order === 'double'
    && !(aromatic.has(bond.a) && aromatic.has(bond.b))).length;
  let ALK = 0;
  if (hasOnlyCH && !hasTripleBond && nonAromaticDoubleBonds <= 1) ALK = 1;

  // RNG: any ring that is not a benzene ring.
  let RNG = 0;
  for (const ring of rings) {
    const isBenzene = ring.length === 6 && ring.every((index) => atoms[index].element === 'C' && aromatic.has(index));
    if (!isBenzene) { RNG = 1; break; }
  }

  // QN: quaternary N = 1, N-oxide = 0.5.
  let QN = 0;
  for (let i = 0; i < atoms.length; i += 1) {
    const atom = atoms[i];
    if (atom.element !== 'N') continue;
    const ns = neighborsOf(graph, i);
    const oxide = ns.some((n) => n.atom.element === 'O' && n.atom.charge < 0);
    if (oxide) QN = Math.max(QN, 0.5);
    else if (atom.charge > 0 && ns.filter((n) => n.atom.element !== 'H').length >= 4) QN = 1;
  }

  // NO2: N with two O neighbors.
  let NO2 = 0;
  for (let i = 0; i < atoms.length; i += 1) {
    if (atoms[i].element === 'N' && isNitroGroup(graph, i)) NO2 += 1;
  }

  // NCS: isothiocyanate 1, thiocyanate 0.5.
  let NCS = 0;
  for (let i = 0; i < atoms.length; i += 1) {
    const atom = atoms[i];
    if (atom.element === 'N') {
      const carbon = neighborsOf(graph, i).find((n) => n.atom.element === 'C' && n.order === 2);
      if (carbon && neighborsOf(graph, carbon.index).some((n) => n.atom.element === 'S' && n.order === 2)) NCS += 1;
    }
    if (atom.element === 'S') {
      const c = neighborsOf(graph, i).find((n) => n.atom.element === 'C' && n.order === 1);
      if (c && neighborsOf(graph, c.index).some((n) => n.atom.element === 'N' && n.order === 3)) NCS += 0.5;
    }
  }

  // BLM: four-membered ring with N and a carbonyl.
  let BLM = 0;
  for (const ring of rings) {
    if (ring.length !== 4) continue;
    const hasN = ring.some((index) => atoms[index].element === 'N');
    const hasCarbonyl = ring.some((index) => atoms[index].element === 'C'
      && neighborsOf(graph, index).some((n) => n.atom.element === 'O' && n.order >= 2));
    if (hasN && hasCarbonyl) BLM = 1;
  }

  const value = -1.041
    + 1.244 * Math.pow(CX, 0.6)
    - 1.017 * Math.pow(NO, 0.9)
    + 0.406 * PRX
    - 0.145 * Math.pow(UB, 0.8)
    + 0.511 * HB
    + 0.268 * POL
    - 2.215 * AMP
    + 0.912 * ALK
    - 0.392 * RNG
    - 3.684 * QN
    + 0.474 * NO2
    + 1.582 * NCS
    + 0.773 * BLM;

  return {
    value: Number(value.toFixed(2)),
    descriptors: { CX, NO, PRX, UB, HB, POL, AMP, ALK, RNG, QN, NO2, NCS, BLM },
    heavyAtoms: heavyAtoms.length,
    aromaticAtoms: aromatic.size,
  };
}

function splitComponents(smiles) {
  if (typeof smiles !== 'string' || !smiles.trim()) return [];
  const parts = [];
  let current = '';
  let bracketDepth = 0;
  for (const ch of smiles) {
    if (ch === '[') bracketDepth += 1;
    if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    if (ch === '.' && bracketDepth === 0) {
      if (current) parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * Estimate MLOGP from a SMILES string. Multi-component salts are reduced to
 * the largest component, which is normally the active molecule.
 */
function estimateMlogp(smiles) {
  const parts = splitComponents(smiles);
  if (!parts.length) return null;

  let best = null;
  for (const part of parts) {
    const result = mlogpDescriptors(part);
    if (result && (!best || result.heavyAtoms > best.heavyAtoms)) best = result;
  }
  if (!best) return null;

  return {
    value: best.value,
    descriptors: best.descriptors,
    model: 'ToxiScreen implementation of Moriguchi (1992)',
  };
}

module.exports = {
  parseSmiles,
  findRings,
  perceiveAromaticity,
  mlogpDescriptors,
  estimateMlogp,
};

if (require.main === module) {
  for (const smiles of [
    'CC(=O)OC1=CC=CC=C1C(=O)O',
    'c1ccccc1',
    'C1=CC=CC=C1',
    'CC(=O)NC1=CC=C(C=C1)O',
    'CC(C)CC1=CC=C(C=C1)C(C)C(=O)O',
    'CCO',
    'NCC(=O)O',
    'Oc1ccccc1C(=O)O',
    'O=[N+]([O-])c1ccccc1',
  ]) {
    console.log(smiles, estimateMlogp(smiles));
  }
}
