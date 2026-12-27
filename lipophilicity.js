/**
 * ToxiScreen lipophilicity models: iLOGP, WLOGP and SILICOS-IT-style logP.
 *
 * - WLOGP is a dependency-free implementation of the Wildman-Crippen (1999)
 *   atom-contribution model using the published atom types. Atom types are
 *   perceived from the molecular graph, including implicit hydrogens, and the
 *   contributions are summed over all heavy atoms and hydrogens.
 * - iLOGP is a 2D, solvation-inspired approximation of the physics-based
 *   iLOGP approach: hydrophobic transfer terms are offset by polar,
 *   hydrogen-bonding and charge desolvation penalties, with an intramolecular
 *   hydrogen-bond correction. It is a ToxiScreen estimate, not the official
 *   SwissADME/GB-SA iLOGP calculation.
 * - SILICOS-IT is a transparent fragment-based estimate inspired by classic
 *   fragment-constant logP schemes. The commercial SILICOS-IT engine is not
 *   reproduced; values are ToxiScreen estimates labeled as such.
 *
 * All three return null when the SMILES cannot be parsed with the supported
 * organic subset (C, N, O, S, P, F, Cl, Br, I, H), rather than emitting an
 * unreliable number. Salts are reduced to their largest component.
 */

'use strict';

const { parseSmiles, findRings, perceiveAromaticity } = require('./mlogp');

const ORGANIC_TWO = new Set(['Cl', 'Br']);
const SUPPORTED_ELEMENTS = new Set(['C', 'N', 'O', 'S', 'P', 'F', 'Cl', 'Br', 'I', 'H']);
const HETERO_ELEMENTS = new Set(['N', 'O', 'P', 'S', 'F', 'Cl', 'Br', 'I']);
const HALOGENS = new Set(['F', 'Cl', 'Br', 'I']);

const MODEL_WLOGP = 'ToxiScreen implementation of Wildman-Crippen (1999)';
const MODEL_ILOGP = 'ToxiScreen solvation-inspired iLOGP approximation';
const MODEL_SILICOS = 'ToxiScreen fragment SILICOS-IT-style estimate';

function bondOrderOf(bond) {
  if (!bond) return 1;
  if (bond.order === 'double') return 2;
  if (bond.order === 'triple') return 3;
  if (bond.order === 'aromatic') return 1.5;
  return 1;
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

function organicImplicitHydrogens(atom, bonds, bondOfNeighbor) {
  if (atom.bracket || atom.element === 'H') return 0;
  const heavyNeighbors = atom.neighbors.filter((edge) => bondOfNeighbor(edge).atom.element !== 'H');
  const bondSum = atom.neighbors.reduce((sum, edge) => sum + bondOrderOf(bondOfNeighbor(edge).bond), 0);
  const element = atom.element;
  // Lowercase aromatic atoms use explicit aromatic-bond tokens (order 1.5).
  if (atom.aromatic) {
    const base = element === 'C' ? 3 : 2;
    return Math.max(0, base - heavyNeighbors.length);
  }
  const valences = {
    B: [3], C: [4], N: [3], O: [2], P: [3, 5], S: [2, 4, 6],
    F: [1], Cl: [1], Br: [1], I: [1],
  }[element];
  if (!valences) return 0;
  let valence = valences.find((candidate) => candidate >= bondSum);
  if (valence === undefined) valence = valences[valences.length - 1];
  if (element === 'N' && atom.charge > 0 && bondSum >= 4) valence = 4;
  return Math.max(0, Math.round(valence - bondSum));
}

function prepareMolecule(smiles) {
  const parts = splitComponents(smiles);
  if (!parts.length) return null;

  let best = null;
  for (const part of parts) {
    const graph = parseSmiles(part);
    if (!graph || !graph.atoms.length) continue;
    if (graph.atoms.some((atom) => !SUPPORTED_ELEMENTS.has(atom.element))) continue;
    const heavyCount = graph.atoms.filter((atom) => atom.element !== 'H').length;
    if (!heavyCount) continue;
    if (!best || heavyCount > best.heavyCount) best = { graph, heavyCount };
  }
  if (!best) return null;

  const { graph } = best;
  const rings = findRings(graph);
  const aromatic = perceiveAromaticity(graph, rings);
  const bondOfNeighbor = (edge) => ({
    bond: graph.bonds[edge.bond],
    atom: graph.atoms[edge.atom],
  });

  const enriched = graph.atoms.map((atom, index) => {
    const heavyNeighborEdges = atom.neighbors.filter((edge) => graph.atoms[edge.atom].element !== 'H');
    const explicitHNeighbors = atom.neighbors.filter((edge) => graph.atoms[edge.atom].element === 'H').length;
    const isAromatic = aromatic.has(index);
    const implicit = isAromatic && !atom.bracket && !atom.aromatic
      ? organicImplicitHydrogens({ ...atom, aromatic: false }, graph.bonds, bondOfNeighbor)
      : organicImplicitHydrogens(atom, graph.bonds, bondOfNeighbor);
    const hCount = (atom.bracket ? atom.hCount : implicit) + explicitHNeighbors;
    const heavyNeighbors = heavyNeighborEdges.map((edge) => {
      const neighbor = graph.atoms[edge.atom];
      const bond = graph.bonds[edge.bond];
      return {
        index: edge.atom,
        atom: neighbor,
        bond,
        order: bondOrderOf(bond),
        aromatic: aromatic.has(edge.atom),
      };
    });
    return {
      index,
      element: atom.element,
      charge: atom.charge || 0,
      aromatic: isAromatic,
      originalAromatic: Boolean(atom.aromatic),
      hCount,
      heavyNeighbors,
    };
  });

  // Second pass: expose the enriched atom objects on neighbor links so typing
  // rules can inspect neighboring atoms directly.
  for (const atom of enriched) {
    for (const n of atom.heavyNeighbors) n.enriched = enriched[n.index];
  }

  const heavyAtoms = enriched.filter((atom) => atom.element !== 'H');
  return {
    atoms: heavyAtoms,
    atomsByIndex: new Map(heavyAtoms.map((atom) => [atom.index, atom])),
    aromatic,
    rings,
  };
}

// ---------------------------------------------------------------------------
// WLOGP - Wildman-Crippen atom contributions
// ---------------------------------------------------------------------------

function isSp3Carbon(atom) {
  return atom.element === 'C'
    && !atom.aromatic
    && !atom.heavyNeighbors.some((n) => n.order >= 2 || n.order === 1.5);
}

function isHetero(element) {
  return HETERO_ELEMENTS.has(element);
}

function isAliphaticHeavy(neighbor) {
  return !neighbor.aromatic;
}

function crippenCarbon(atom) {
  const neighbors = atom.heavyNeighbors;
  const h = atom.hCount;
  if (atom.aromatic) {
    const exo = neighbors.filter((n) => !n.aromatic);
    const halogen = exo.find((n) => HALOGENS.has(n.atom.element));
    if (halogen) {
      return { F: 0, Cl: 0.245, Br: 0.198, I: 0 }[halogen.atom.element];
    }
    if (exo.some((n) => n.order === 2 && ['C', 'N', 'O'].includes(n.atom.element))) return -0.8186; // C25
    if (h >= 1) return 0.1581; // C18
    const aromaticNeighbors = neighbors.filter((n) => n.aromatic).length;
    if (aromaticNeighbors >= 3) return 0.2955; // C19
    if (h === 0 && neighbors.length === 2) {
      // C13: aromatic carbon bonded to an unsupported/exotic element. Those
      // elements are filtered out earlier, so this is only a fallback.
      return 0.08129;
    }
    if (exo.length) {
      const nearest = exo[0];
      if (nearest.aromatic) return 0.2713; // C20
      if (nearest.atom.element === 'C') return 0.136; // C21
      if (nearest.atom.element === 'N') return 0.4619; // C22
      if (nearest.atom.element === 'O') return 0.5437; // C23
      if (nearest.atom.element === 'S') return 0.1893; // C24
    }
    return 0.08129; // CS
  }

  const hasMultiple = neighbors.some((n) => n.order >= 2);
  if (!hasMultiple) {
    const hetero = neighbors.filter((n) => isHetero(n.atom.element));
    const aliphatic = neighbors.filter(isAliphaticHeavy);
    const aromatic = neighbors.filter((n) => n.aromatic);
    if (h >= 3 && hetero.length) {
      if (aromatic.length) return aromatic[0].atom.element === 'C' ? 0.08452 : -0.1444;
      return -0.2035; // C3
    }
    if (hetero.length && h <= 2 && neighbors.length >= 2 && aliphatic.length >= 2) return -0.2051; // C4
    if (h >= 3 && aromatic.length) {
      return aromatic[0].atom.element === 'C' ? 0.08452 : -0.1444; // C8/C9
    }
    if (h === 2 && aromatic.length) return -0.0516; // C10
    if (h === 1 && aromatic.length) return 0.1193; // C11
    if (h === 0 && aromatic.length) return -0.0967; // C12
    if (!hetero.length) return h >= 2 ? 0.1441 : 0; // C1 / C2
    return 0.08129;
  }

  const triple = neighbors.find((n) => n.order === 3);
  if (triple) return 0.0017; // C7
  const double = neighbors.find((n) => n.order === 2);
  if (double) {
    const other = double.atom;
    if (other.element !== 'C') return -0.2783; // C5
    if (double.aromatic) return 0.264; // C26
    if (neighbors.some((n) => n.aromatic)) return 0.264; // C26
    return 0.1551; // C6
  }
  return 0.08129;
}

function crippenNitrogen(atom) {
  const neighbors = atom.heavyNeighbors;
  const h = atom.hCount;
  if (atom.aromatic) return atom.charge > 0 ? -1.119 : -0.3239; // N12 / N11
  if (atom.charge > 0 && h >= 1) return -1.95; // N10
  if (atom.charge < 0) return 0.2887; // N14
  if (atom.charge > 0) {
    if (neighbors.some((n) => n.order === 3)) return 0.2887; // N14
    return -0.3396; // N13 (quaternary / iminium)
  }
  if (neighbors.some((n) => n.order === 3)) return 0.01508; // N9
  const double = neighbors.find((n) => n.order === 2);
  if (double) return h >= 1 ? 0.08387 : 0.1836; // N5 / N6
  const hasAromaticNeighbor = neighbors.some((n) => n.aromatic);
  if (h >= 2) return hasAromaticNeighbor ? -1.027 : -1.019; // N3 / N1
  if (h === 1) return hasAromaticNeighbor ? -0.5188 : -0.7096; // N4 / N2
  if (hasAromaticNeighbor) return -0.4458; // N8
  return -0.3187; // N7
}

function crippenOxygen(atom) {
  const neighbors = atom.heavyNeighbors;
  const h = atom.hCount;
  if (atom.aromatic) return 0.1552; // O1
  if (h > 0) return -0.2893; // O2
  const double = neighbors.find((n) => n.order === 2);
  if (atom.charge < 0) {
    const nbr = neighbors[0]?.atom;
    if (nbr?.element === 'N') return 0.0335; // O5
    if (nbr?.element === 'S') return -0.3339; // O6
    if (nbr?.element === 'C') {
      const neighborAtom = neighbors[0].enriched;
      if (neighborAtom?.heavyNeighbors.some((n) => n.index !== atom.index && n.atom.element === 'O' && n.order === 2)) {
        return -1.326; // O12 carboxylate
      }
    }
    return -1.189; // O7
  }
  if (neighbors.length === 1 && double) {
    const other = double.atom;
    if (other.element === 'N' || other.element === 'O') return 0.0335; // O5
    if (other.element === 'S') return -0.3339; // O6
    if (other.element === 'C') {
      if (double.aromatic) return 0.1788; // O8
      const carbon = double.enriched;
      const otherHeavy = carbon.heavyNeighbors.filter((n) => n.index !== atom.index);
      const heteroOnCarbon = otherHeavy.filter((n) => isHetero(n.atom.element));
      if (heteroOnCarbon.length >= 2) return 0.4833; // O11 carbonate/urea
      const aromaticOnCarbon = otherHeavy.some((n) => n.aromatic);
      if (aromaticOnCarbon && (otherHeavy.length >= 2 || carbon.hCount >= 1)) return 0.1129; // O10
      return -0.1526; // O9
    }
    return -0.1188;
  }
  if (neighbors.length >= 2) {
    if (neighbors.some((n) => n.aromatic)) return -0.4195; // O4
    return -0.0684; // O3
  }
  return -0.1188; // OS
}

function crippenSulfur(atom) {
  if (atom.aromatic) return 0.6237; // S3
  if (atom.charge !== 0) return -0.0024; // S2
  if (atom.heavyNeighbors.some((n) => n.order === 2 && ['N', 'O', 'P', 'S'].includes(n.atom.element))) {
    return -0.0024; // S2 (sulfoxide/sulfone/sulfonamide)
  }
  return 0.6482; // S1
}

function crippenHydrogen(atom) {
  const element = atom.element;
  if (element === 'C' || element === 'H') return 0.123; // H1
  if (element === 'N') return 0.2142; // H3
  if (element === 'S' || element === 'P' || HALOGENS.has(element)) return -0.2677; // H2
  if (element === 'O') {
    const neighbors = atom.heavyNeighbors;
    if (neighbors.some((n) => n.atom.element === 'N')) return 0.2142; // H3 (H-O-N)
    if (neighbors.some((n) => n.atom.element === 'S' || n.atom.element === 'O')) return 0.298; // H4
    if (neighbors.some((n) => n.aromatic && n.atom.element === 'C')) return -0.2677; // H2 phenol
    if (neighbors.some((n) => n.atom.element === 'C' && isSp3Carbon(n.enriched))) return -0.2677; // H2 alcohol
    if (neighbors.some((n) => n.atom.element === 'C'
      && n.enriched.heavyNeighbors.some((nn) => nn.order === 2 && ['C', 'N', 'O', 'S'].includes(nn.atom.element)))) {
      return 0.298; // H4 enol/carboxylic acid
    }
    return -0.2677; // H2 (water, O-P, ...)
  }
  return 0.1125; // HS
}

function crippenHeavyContribution(atom) {
  switch (atom.element) {
    case 'C': return crippenCarbon(atom);
    case 'N': return crippenNitrogen(atom);
    case 'O': return crippenOxygen(atom);
    case 'S': return crippenSulfur(atom);
    case 'P': return 0.8612;
    case 'F': return atom.charge !== 0 ? -2.996 : 0.4202;
    case 'Cl': return atom.charge !== 0 ? -2.996 : 0.6895;
    case 'Br': return atom.charge !== 0 ? -2.996 : 0.8456;
    case 'I': return atom.charge !== 0 ? -2.996 : 0.8857;
    default: return 0;
  }
}

function roundedLogP(value) {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function computeWlogp(molecule) {
  let total = 0;
  let atomContributions = 0;
  for (const atom of molecule.atoms) {
    const heavy = crippenHeavyContribution(atom);
    total += heavy;
    atomContributions += 1;
    if (atom.hCount > 0) {
      total += atom.hCount * crippenHydrogen(atom);
      atomContributions += atom.hCount;
    }
  }
  return {
    value: roundedLogP(total),
    heavyAtoms: molecule.atoms.length,
    atomCount: atomContributions,
    model: MODEL_WLOGP,
  };
}

// ---------------------------------------------------------------------------
// Shared graph helpers for the solvation and fragment models
// ---------------------------------------------------------------------------

function graphDistance(molecule, start, goal, maxDistance = 4) {
  if (start === goal) return 0;
  const visited = new Set([start]);
  let frontier = [start];
  for (let distance = 1; distance <= maxDistance; distance += 1) {
    const next = [];
    for (const index of frontier) {
      const atom = molecule.atomsByIndex.get(index);
      if (!atom) continue;
      for (const neighbor of atom.heavyNeighbors) {
        if (neighbor.index === goal) return distance;
        if (!visited.has(neighbor.index)) {
          visited.add(neighbor.index);
          next.push(neighbor.index);
        }
      }
    }
    if (!next.length) break;
    frontier = next;
  }
  return null;
}

function hasDoubleTo(atom, element) {
  return atom.heavyNeighbors.some((n) => n.order === 2 && n.atom.element === element);
}

function hasCarbonylNeighbor(atom) {
  return atom.heavyNeighbors.some((n) => n.atom.element === 'C' && hasDoubleTo(n.enriched, 'O'));
}

function aromaticRingCount(molecule) {
  let count = 0;
  for (const ring of molecule.rings) {
    if (ring.length <= 8 && ring.every((index) => molecule.aromatic.has(index))) count += 1;
  }
  return count;
}

function aliphaticRingCount(molecule) {
  let count = 0;
  for (const ring of molecule.rings) {
    if (ring.length <= 8 && !ring.every((index) => molecule.aromatic.has(index))) count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// iLOGP - solvation-inspired approximation
// ---------------------------------------------------------------------------

function ilogpAtomTerm(atom) {
  const element = atom.element;
  const neighbors = atom.heavyNeighbors;
  const h = atom.hCount;
  const aromaticNeighbor = neighbors.some((n) => n.aromatic);

  if (element === 'C') {
    if (atom.aromatic) {
      const exo = neighbors.filter((n) => !n.aromatic);
      if (exo.some((n) => isHetero(n.atom.element))) return 0.18;
      if (exo.length) return 0.28;
      return h > 0 ? 0.33 : 0.28;
    }
    if (neighbors.some((n) => n.order === 3)) return 0.10;
    const double = neighbors.find((n) => n.order === 2);
    if (double) {
      if (double.atom.element !== 'C') return 0.10;
      return 0.30;
    }
    const hetero = neighbors.filter((n) => isHetero(n.atom.element)).length;
    if (hetero === 0) return h >= 2 ? 0.50 : 0.40;
    if (hetero === 1) return 0.25;
    return 0.05;
  }

  if (HALOGENS.has(element)) {
    return { F: 0.20, Cl: 0.65, Br: 0.85, I: 1.05 }[element] * (atom.charge !== 0 ? 0.5 : 1);
  }

  if (element === 'S') {
    if (atom.aromatic) return 0.45;
    if (neighbors.some((n) => n.order === 2 && ['N', 'O', 'P', 'S'].includes(n.atom.element))) return -0.30;
    return h > 0 ? 0.25 : 0.40;
  }

  if (element === 'P') return 0.15;

  if (element === 'N') {
    if (atom.aromatic) {
      if (atom.charge > 0) return -0.80;
      return h > 0 ? -0.45 : -0.55;
    }
    if (atom.charge > 0) return h > 0 ? -0.90 : -0.80;
    if (atom.charge < 0) return -0.80;
    const oxygenNeighbors = neighbors.filter((n) => n.atom.element === 'O').length;
    if (oxygenNeighbors >= 2) return -0.10; // nitro N
    if (neighbors.some((n) => n.order === 3)) return -0.55; // nitrile
    if (hasCarbonylNeighbor(atom)) return -0.35; // amide N
    if (neighbors.some((n) => n.order === 2)) return -0.30; // imine N
    if (h >= 2) return aromaticNeighbor ? -0.50 : -0.80;
    if (h === 1) return aromaticNeighbor ? -0.35 : -0.55;
    return aromaticNeighbor ? -0.15 : -0.30;
  }

  if (element === 'O') {
    if (atom.aromatic) return -0.10;
    if (atom.charge < 0) {
      const nbr = neighbors[0]?.atom;
      if (nbr?.element === 'N') return -0.25; // nitro O-
      if (nbr?.element === 'C' && hasDoubleTo(neighbors[0].enriched, 'O')) return -0.80; // carboxylate
      return -0.80;
    }
    if (h > 0) {
      const heavy = neighbors[0]?.atom;
      if (heavy?.element === 'C') {
        const carbon = neighbors[0].enriched;
        if (carbon.aromatic) return -0.60; // phenol
        if (hasDoubleTo(carbon, 'O')) return -0.65; // carboxylic acid OH
      }
      return -1.05; // alcohol / other OH
    }
    const double = neighbors.find((n) => n.order === 2);
    if (double) {
      if (double.atom.element === 'N' || double.atom.element === 'O') return -0.25;
      if (double.atom.element === 'S') return -0.35;
      if (double.atom.element === 'C') {
        if (double.atom.aromatic) return -0.35;
        const carbon = double.enriched;
        const heteroOnCarbon = carbon.heavyNeighbors.filter((n) => n.index !== atom.index && isHetero(n.atom.element)).length;
        return heteroOnCarbon >= 2 ? -0.35 : -0.40;
      }
      return -0.35;
    }
    if (neighbors.length >= 2) {
      const esterO = neighbors.some((n) => n.atom.element === 'C' && hasDoubleTo(n.enriched, 'O'));
      if (esterO) return -0.20;
      return aromaticNeighbor ? -0.30 : -0.25;
    }
    return -0.35;
  }

  return 0;
}

function computeIlogp(molecule) {
  let total = 0;
  for (const atom of molecule.atoms) total += ilogpAtomTerm(atom);
  total += 0.15 * aromaticRingCount(molecule);

  // Intramolecular hydrogen-bond bonus: donor (O-H / N-H) and acceptor within
  // 2-4 bonds can form a 5-7 membered pseudo-ring that screens polarity.
  const donors = molecule.atoms.filter((atom) => (atom.element === 'O' || atom.element === 'N')
    && atom.hCount > 0
    && atom.charge <= 0);
  const acceptors = molecule.atoms.filter((atom) => (atom.element === 'O' || atom.element === 'N')
    && atom.charge <= 0
    && atom.hCount === 0
    && atom.heavyNeighbors.length > 0);
  let hBondBonus = 0;
  for (const donor of donors) {
    for (const acceptor of acceptors) {
      if (donor.index === acceptor.index) continue;
      const distance = graphDistance(molecule, donor.index, acceptor.index, 4);
      if (distance !== null && distance >= 2 && distance <= 4) {
        hBondBonus += 0.4;
        break;
      }
    }
    if (hBondBonus >= 0.8) break;
  }
  hBondBonus = Math.min(hBondBonus, 0.8);
  total += hBondBonus;

  return {
    value: roundedLogP(total),
    heavyAtoms: molecule.atoms.length,
    intramolecularHBondBonus: hBondBonus,
    model: MODEL_ILOGP,
  };
}

// ---------------------------------------------------------------------------
// SILICOS-IT-style fragment model
// ---------------------------------------------------------------------------

function silicosBaseAtomTerms(molecule) {
  let total = 0;
  for (const atom of molecule.atoms) {
    switch (atom.element) {
      case 'C':
        total += atom.aromatic ? 0.30 : 0.45;
        break;
      case 'F': total += 0.20; break;
      case 'Cl': total += 0.70; break;
      case 'Br': total += 0.90; break;
      case 'I': total += 1.10; break;
      case 'S': total += atom.aromatic ? 0.45 : 0.40; break;
      case 'P': total += 0.15; break;
      default: break;
    }
  }
  total += 0.20 * aromaticRingCount(molecule);
  total += 0.15 * aliphaticRingCount(molecule);
  return total;
}

function computeSilicosIt(molecule) {
  let value = silicosBaseAtomTerms(molecule);
  const used = new Set();
  const groups = {};

  const addGroup = (name, delta) => {
    value += delta;
    groups[name] = (groups[name] || 0) + 1;
  };

  // Carbonyl-centred groups: carboxylic acid, ester, amide, ketone/aldehyde.
  for (const atom of molecule.atoms) {
    if (atom.element !== 'C' || used.has(atom.index)) continue;
    const carbonylO = atom.heavyNeighbors.find((n) => n.atom.element === 'O' && n.order === 2);
    if (!carbonylO) continue;

    const singleO = atom.heavyNeighbors.find((n) => n.atom.element === 'O' && n.order === 1 && n !== carbonylO);
    const singleN = atom.heavyNeighbors.find((n) => n.atom.element === 'N' && n.order === 1);
    used.add(atom.index);
    used.add(carbonylO.index);

    if (singleO) {
      used.add(singleO.index);
      const esterO = singleO.enriched.heavyNeighbors.some((n) => n.index !== atom.index && n.atom.element === 'C' && n.order === 1);
      const acidicO = singleO.enriched.hCount > 0 || singleO.enriched.charge < 0;
      if (esterO && !acidicO) {
        addGroup('ester', -0.95);
      } else {
        addGroup('carboxylicAcid', -1.10);
      }
    } else if (singleN) {
      used.add(singleN.index);
      addGroup('amide', -1.35);
    } else {
      addGroup('carbonyl', -1.15);
    }
  }

  // Nitro, nitrile, aromatic nitrogen.
  for (const atom of molecule.atoms) {
    if (used.has(atom.index)) continue;
    if (atom.element === 'N') {
      const oxygens = atom.heavyNeighbors.filter((n) => n.atom.element === 'O');
      if (oxygens.length >= 2) {
        used.add(atom.index);
        for (const o of oxygens) used.add(o.index);
        addGroup('nitro', -0.85);
        continue;
      }
      if (atom.heavyNeighbors.some((n) => n.order === 3)) {
        used.add(atom.index);
        const carbon = atom.heavyNeighbors.find((n) => n.atom.element === 'C' && n.order === 3);
        if (carbon) used.add(carbon.index);
        addGroup('nitrile', -1.20);
        continue;
      }
      if (atom.aromatic) {
        used.add(atom.index);
        addGroup(atom.hCount > 0 ? 'aromaticNH' : 'aromaticN', atom.hCount > 0 ? -0.20 : -0.35);
      }
    }
  }

  // Hydroxyl and ether oxygens remaining.
  for (const atom of molecule.atoms) {
    if (atom.element !== 'O' || used.has(atom.index) || atom.aromatic) continue;
    if (atom.charge < 0) {
      used.add(atom.index);
      addGroup('anion', -1.20);
      continue;
    }
    if (atom.hCount > 0) {
      used.add(atom.index);
      const phenolic = atom.heavyNeighbors.some((n) => n.aromatic);
      addGroup(phenolic ? 'phenol' : 'alcohol', phenolic ? -0.65 : -1.15);
      continue;
    }
    if (atom.heavyNeighbors.length >= 2) {
      used.add(atom.index);
      addGroup('ether', -0.45);
    }
  }

  // Remaining nitrogens are amines or imines.
  for (const atom of molecule.atoms) {
    if (atom.element !== 'N' || used.has(atom.index)) continue;
    used.add(atom.index);
    if (atom.charge > 0) {
      addGroup('cationicN', -0.80);
      continue;
    }
    if (atom.charge < 0) {
      addGroup('anionicN', -0.80);
      continue;
    }
    if (atom.heavyNeighbors.some((n) => n.order === 2)) {
      addGroup('imine', -0.60);
      continue;
    }
    const aromaticNeighbor = atom.heavyNeighbors.some((n) => n.aromatic);
    if (atom.hCount >= 2) addGroup('amine', aromaticNeighbor ? -0.75 : -1.00);
    else if (atom.hCount === 1) addGroup('amine', aromaticNeighbor ? -0.55 : -0.75);
    else addGroup('amine', aromaticNeighbor ? -0.30 : -0.45);
  }

  // Sulfur oxidation states (thioether/thiol already counted in the base).
  for (const atom of molecule.atoms) {
    if (atom.element !== 'S' || atom.aromatic) continue;
    const oxygens = atom.heavyNeighbors.filter((n) => n.atom.element === 'O').length;
    if (oxygens >= 2) addGroup('sulfone', -2.10);
    else if (oxygens === 1) addGroup('sulfoxide', -1.55);
  }

  return {
    value: roundedLogP(value),
    heavyAtoms: molecule.atoms.length,
    groups,
    model: MODEL_SILICOS,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function withMolecule(smiles, compute) {
  const molecule = prepareMolecule(smiles);
  if (!molecule) return null;
  return compute(molecule);
}

function estimateWlogp(smiles) {
  return withMolecule(smiles, computeWlogp);
}

function estimateIlogp(smiles) {
  return withMolecule(smiles, computeIlogp);
}

function estimateSilicosIt(smiles) {
  return withMolecule(smiles, computeSilicosIt);
}

function estimateLipophilicity(smiles) {
  const molecule = prepareMolecule(smiles);
  if (!molecule) return { ilogp: null, wlogp: null, silicosIt: null };
  return {
    ilogp: computeIlogp(molecule),
    wlogp: computeWlogp(molecule),
    silicosIt: computeSilicosIt(molecule),
  };
}

module.exports = {
  prepareMolecule,
  computeWlogp,
  computeIlogp,
  computeSilicosIt,
  estimateWlogp,
  estimateIlogp,
  estimateSilicosIt,
  estimateLipophilicity,
  crippenHeavyContribution,
  crippenHydrogen,
  MODEL_WLOGP,
  MODEL_ILOGP,
  MODEL_SILICOS,
};
