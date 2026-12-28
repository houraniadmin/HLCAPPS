import {
  AlertTriangle,
  Building2,
  Maximize2,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Search,
  User,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, formatGstDateTime } from '../lib/api';

// ---------------------------------------------------------------------------
// Shared Types
// ---------------------------------------------------------------------------

export interface NexlPipelineCurrencyStage {
  currencyCode: string;
  exponent: number;
  statusName: string;
  outcome: string;
  count: number;
  totalCents: string | null;
  formattedTotal: string | null;
}

export interface NexlTimelineMonth {
  month: string; // YYYY-MM
  meetings: number;
  activities: number;
  opportunities: number;
  anomalyCount: number;
}

interface RelationshipItem {
  key: string;
  companyId: string | null;
  companyName: string;
  companyDomain: string | null;
  employeeName: string;
  employeeEmail: string | null;
  employeeTitle: string | null;
  meetingsCount: number;
  activitiesCount: number;
  opportunitiesCount: number;
  apiInteractionsTotal: number | null;
  totalTouchpoints: number;
  lastInteractionAt: string | null;
  source: 'nexl_relationship_partners' | 'derived_interactions' | 'combined';
  suggestedPartyLink?: { id: string; name: string } | null;
  suggestedThreeEClient?: { clientNumber: string; name: string } | null;
}

// ---------------------------------------------------------------------------
// Graph #1: Interactive Relationship Network Graph (Colleagues <-> Companies)
// ---------------------------------------------------------------------------

interface GraphNode {
  id: string;
  kind: 'colleague' | 'company';
  label: string;
  subtitle: string | null;
  email: string | null;
  totalTouchpoints: number;
  connectionsCount: number;
  lastInteractionAt: string | null;
  suggestedPartyLink?: { id: string; name: string } | null;
  suggestedThreeEClient?: { clientNumber: string; name: string } | null;
  baseX: number;
  baseY: number;
}

function truncateLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function NexlRelationshipNetworkGraph({
  activeUserId,
  onSelectCompanyDirectory,
}: {
  activeUserId: string;
  onSelectCompanyDirectory?: (companyName: string) => void;
}) {
  const [sourceFilter, setSourceFilter] = useState<'all' | 'api' | 'derived'>('all');
  const [searchText, setSearchText] = useState('');
  const [minTouchpoints, setMinTouchpoints] = useState(1);
  const [limit, setLimit] = useState(40);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<RelationshipItem[]>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [emailsVisible, setEmailsVisible] = useState(false);

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, { dx: number; dy: number }>>({});
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);

  const dragRef = useRef<{
    kind: 'node' | 'pan';
    nodeId?: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({
      page: '1',
      pageSize: '100',
      source: sourceFilter,
    });
    if (searchText.trim()) qs.set('q', searchText.trim());
    apiRequest<{
      items: RelationshipItem[];
      total: number;
      emailsVisible: boolean;
      disclaimer: string;
    }>(`/api/nexl/relationships?${qs.toString()}`, activeUserId)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items ?? []);
        setEmailsVisible(Boolean(res.emailsVisible));
        setDisclaimer(res.disclaimer || '');
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeUserId, sourceFilter, searchText]);

  const filteredEdges = useMemo(
    () =>
      items
        .filter((r) => {
          if (r.totalTouchpoints >= minTouchpoints) return true;
          // Verified companyRelationshipPartners rows represent a direct partner link
          // even when interactionsTotal is null/0 or omitted by the tenant GraphQL schema.
          if (minTouchpoints <= 1 && (r.source === 'nexl_relationship_partners' || r.source === 'combined')) {
            return true;
          }
          return false;
        })
        .slice(0, limit),
    [items, minTouchpoints, limit]
  );

  const { nodes, edges, maxEdgeWeight, svgWidth, svgHeight } = useMemo(() => {
    const colMap = new Map<string, GraphNode>();
    const compMap = new Map<string, GraphNode>();

    for (const r of filteredEdges) {
      const colId = `col:${(r.employeeEmail || r.employeeName).toLowerCase()}`;
      const existingCol = colMap.get(colId);
      if (!existingCol) {
        colMap.set(colId, {
          id: colId,
          kind: 'colleague',
          label: r.employeeName,
          subtitle: r.employeeTitle,
          email: r.employeeEmail,
          totalTouchpoints: r.totalTouchpoints,
          connectionsCount: 1,
          lastInteractionAt: r.lastInteractionAt,
          baseX: 250,
          baseY: 0,
        });
      } else {
        existingCol.totalTouchpoints += r.totalTouchpoints;
        existingCol.connectionsCount += 1;
        if (r.lastInteractionAt && (!existingCol.lastInteractionAt || r.lastInteractionAt > existingCol.lastInteractionAt)) {
          existingCol.lastInteractionAt = r.lastInteractionAt;
        }
      }

      const compId = `comp:${(r.companyId || r.companyName).toLowerCase()}`;
      const existingComp = compMap.get(compId);
      if (!existingComp) {
        compMap.set(compId, {
          id: compId,
          kind: 'company',
          label: r.companyName,
          subtitle: r.companyDomain,
          email: null,
          totalTouchpoints: r.totalTouchpoints,
          connectionsCount: 1,
          lastInteractionAt: r.lastInteractionAt,
          suggestedPartyLink: r.suggestedPartyLink ?? null,
          suggestedThreeEClient: r.suggestedThreeEClient ?? null,
          baseX: 710,
          baseY: 0,
        });
      } else {
        existingComp.totalTouchpoints += r.totalTouchpoints;
        existingComp.connectionsCount += 1;
        if (r.lastInteractionAt && (!existingComp.lastInteractionAt || r.lastInteractionAt > existingComp.lastInteractionAt)) {
          existingComp.lastInteractionAt = r.lastInteractionAt;
        }
      }
    }

    const colList = Array.from(colMap.values()).sort((a, b) => b.totalTouchpoints - a.totalTouchpoints);
    const compList = Array.from(compMap.values()).sort((a, b) => b.totalTouchpoints - a.totalTouchpoints);

    const rows = Math.max(colList.length, compList.length, 4);
    const height = Math.max(430, Math.min(820, rows * 42 + 80));
    const width = 960;
    const padY = 46;
    const usableH = height - padY * 2;

    colList.forEach((n, i) => {
      n.baseY = colList.length === 1 ? height / 2 : padY + (i / (colList.length - 1)) * usableH;
    });
    compList.forEach((n, i) => {
      n.baseY = compList.length === 1 ? height / 2 : padY + (i / (compList.length - 1)) * usableH;
    });

    const nodeList = [...colList, ...compList];
    const edgeList = filteredEdges.map((r) => ({
      ...r,
      fromId: `col:${(r.employeeEmail || r.employeeName).toLowerCase()}`,
      toId: `comp:${(r.companyId || r.companyName).toLowerCase()}`,
    }));
    const maxW = Math.max(1, ...edgeList.map((e) => e.totalTouchpoints));

    return {
      nodes: nodeList,
      edges: edgeList,
      maxEdgeWeight: maxW,
      svgWidth: width,
      svgHeight: height,
    };
  }, [filteredEdges]);

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const focusNodeId = hoveredNodeId || selectedNodeId;
  const connectedIds = useMemo(() => {
    const s = new Set<string>();
    if (!focusNodeId) return s;
    s.add(focusNodeId);
    for (const e of edges) {
      if (e.fromId === focusNodeId) s.add(e.toId);
      if (e.toId === focusNodeId) s.add(e.fromId);
    }
    return s;
  }, [focusNodeId, edges]);

  const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null;
  const selectedEdges = useMemo(() => {
    if (!selectedNodeId) return [];
    return edges
      .filter((e) => e.fromId === selectedNodeId || e.toId === selectedNodeId)
      .sort((a, b) => b.totalTouchpoints - a.totalTouchpoints);
  }, [selectedNodeId, edges]);

  const getNodePos = (n: GraphNode) => {
    const off = nodeOffsets[n.id];
    return { x: n.baseX + (off?.dx ?? 0), y: n.baseY + (off?.dy ?? 0) };
  };

  function handlePointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const d = dragRef.current;
    if (!d) return;
    const dxPx = e.clientX - d.startClientX;
    const dyPx = e.clientY - d.startClientY;
    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) d.moved = true;
    if (d.kind === 'pan') {
      setPan({ x: d.origX + dxPx, y: d.origY + dyPx });
    } else if (d.kind === 'node' && d.nodeId && svgRef.current) {
      const rect = svgRef.current.getBoundingClientRect();
      const scaleX = svgWidth / Math.max(1, rect.width * zoom);
      const scaleY = svgHeight / Math.max(1, rect.height * zoom);
      setNodeOffsets((prev) => ({
        ...prev,
        [d.nodeId!]: { dx: d.origX + dxPx * scaleX, dy: d.origY + dyPx * scaleY },
      }));
    }
  }

  function handlePointerUp() {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.kind === 'node' && d.nodeId && !d.moved) {
      setSelectedNodeId((prev) => (prev === d.nodeId ? null : d.nodeId!));
    }
  }

  function handleResetView() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNodeOffsets({});
    setSelectedNodeId(null);
  }

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Network className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
            <span>Interactive Relationship Network (Colleagues ↔ Companies)</span>
          </h2>
          <p className="text-[11px] text-slate-500">
            Hover to highlight network paths · Drag any node or canvas to arrange · Click a node for details · Strictly Ethical Wall-filtered server-side
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out"
            className="p-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[11px] w-11 text-center">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in"
            className="p-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleResetView}
            className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="relative min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Filter colleague or company…"
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
          />
        </div>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as 'all' | 'api' | 'derived')}
          aria-label="Filter relationship source"
          className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
        >
          <option value="all">All Sources (API + Derived)</option>
          <option value="api">API: companyRelationshipPartners</option>
          <option value="derived">Derived (Meetings / Activities / Opps)</option>
        </select>
        <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400">
          <span>Min touchpoints:</span>
          <input
            type="range"
            min={0}
            max={Math.max(5, Math.min(20, maxEdgeWeight))}
            value={minTouchpoints}
            onChange={(e) => setMinTouchpoints(Number(e.target.value))}
            className="w-24 accent-[#1E3A5F]"
          />
          <span className="font-mono font-semibold w-5">{minTouchpoints}</span>
        </label>
        <select
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          aria-label="Edge limit"
          className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-950"
        >
          <option value={20}>Top 20 links</option>
          <option value={40}>Top 40 links</option>
          <option value={60}>Top 60 links</option>
        </select>
        <div className="ml-auto flex items-center gap-3 text-[10px] text-slate-500">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-[#1E3A5F] inline-block" /> Colleague
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-[#0F766E] inline-block" /> Company
          </span>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        {/* SVG Network Canvas */}
        <div className={`${selectedNode ? 'xl:col-span-3' : 'xl:col-span-4'} relative border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-50/70 dark:bg-slate-950 overflow-hidden`}>
          {loading ? (
            <div className="h-[430px] flex items-center justify-center text-xs text-slate-500">
              Building Ethical Wall-filtered relationship network…
            </div>
          ) : nodes.length === 0 ? (
            <div className="h-[340px] flex flex-col items-center justify-center gap-2 text-center px-6">
              <Network className="w-8 h-8 text-slate-300 dark:text-slate-700" />
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {sourceFilter === 'api'
                  ? 'No companyRelationshipPartners links matched'
                  : 'No relationship links available yet'}
              </div>
              <div className="text-[11px] text-slate-500 max-w-md">
                {sourceFilter === 'api'
                  ? 'Run Sync All Collections to pull NEXL companyRelationshipPartners, or verify in NEXL Integration Tests whether your tenant returned partner rows.'
                  : <>Run <strong>Sync All Collections</strong> to populate live colleague-to-company connections and relationship partners. Zero illustrative or mock edges are shown.</>}
              </div>
            </div>
          ) : (
            <svg
              ref={svgRef}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-[460px] select-none cursor-grab active:cursor-grabbing"
              onPointerDown={(e) => {
                if ((e.target as Element).getAttribute('data-node') === '1') return;
                dragRef.current = {
                  kind: 'pan',
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  origX: pan.x,
                  origY: pan.y,
                  moved: false,
                };
              }}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              onWheel={(e) => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                setZoom((z) => Math.max(0.6, Math.min(2.2, Number((z + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)))));
              }}
            >
              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {/* Column Headers */}
                <text x={250} y={22} textAnchor="end" className="fill-slate-400 text-[10px] font-semibold uppercase tracking-wider">
                  Internal Colleagues
                </text>
                <text x={710} y={22} textAnchor="start" className="fill-slate-400 text-[10px] font-semibold uppercase tracking-wider">
                  Companies (Wall-Filtered)
                </text>

                {/* Curved Bezier Edges */}
                {edges.map((e) => {
                  const nA = nodeById.get(e.fromId);
                  const nB = nodeById.get(e.toId);
                  if (!nA || !nB) return null;
                  const pA = getNodePos(nA);
                  const pB = getNodePos(nB);
                  const active = !focusNodeId || e.fromId === focusNodeId || e.toId === focusNodeId;
                  const weight = 1 + (e.totalTouchpoints / maxEdgeWeight) * 5;
                  const midX = (pA.x + pB.x) / 2;
                  const strokeColor =
                    e.source === 'nexl_relationship_partners' || e.source === 'combined'
                      ? '#0F766E'
                      : '#1E3A5F';
                  return (
                    <path
                      key={e.key}
                      d={`M ${pA.x} ${pA.y} C ${midX} ${pA.y}, ${midX} ${pB.y}, ${pB.x} ${pB.y}`}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={active && focusNodeId ? Math.max(weight, 2.2) : weight}
                      strokeOpacity={active ? (focusNodeId ? 0.78 : 0.28) : 0.05}
                      className="transition-opacity duration-150"
                    >
                      <title>
                        {e.employeeName} ↔ {e.companyName}:{' '}
                        {e.totalTouchpoints > 0
                          ? `${e.totalTouchpoints} touchpoint(s) (${e.meetingsCount}M / ${e.activitiesCount}A / ${e.opportunitiesCount}O)`
                          : 'Relationship partner link (API)'}
                      </title>
                    </path>
                  );
                })}

                {/* Nodes */}
                {nodes.map((n) => {
                  const pos = getNodePos(n);
                  const isCol = n.kind === 'colleague';
                  const isFocused = selectedNodeId === n.id || hoveredNodeId === n.id;
                  const isConnected = !focusNodeId || connectedIds.has(n.id);
                  const r = 6 + Math.min(8, Math.sqrt(n.totalTouchpoints) * 1.4);
                  return (
                    <g
                      key={n.id}
                      transform={`translate(${pos.x}, ${pos.y})`}
                      style={{ opacity: isConnected ? 1 : 0.2 }}
                      className="cursor-pointer transition-opacity duration-150"
                      onMouseEnter={() => setHoveredNodeId(n.id)}
                      onMouseLeave={() => setHoveredNodeId((prev) => (prev === n.id ? null : prev))}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        const off = nodeOffsets[n.id];
                        dragRef.current = {
                          kind: 'node',
                          nodeId: n.id,
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origX: off?.dx ?? 0,
                          origY: off?.dy ?? 0,
                          moved: false,
                        };
                      }}
                    >
                      <circle
                        data-node="1"
                        r={isFocused ? r + 2.5 : r}
                        fill={isCol ? '#1E3A5F' : '#0F766E'}
                        stroke={isFocused ? '#F59E0B' : '#FFFFFF'}
                        strokeWidth={isFocused ? 2.5 : 1.5}
                      />
                      <text
                        data-node="1"
                        x={isCol ? -(r + 8) : r + 8}
                        y={3.5}
                        textAnchor={isCol ? 'end' : 'start'}
                        className="fill-slate-800 dark:fill-slate-200 text-[11px] font-medium"
                      >
                        {truncateLabel(n.label, 28)}
                      </text>
                      {n.suggestedThreeEClient && (
                        <title>Matched 3E Client #{n.suggestedThreeEClient.clientNumber}</title>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
          <div className="px-3 py-1.5 border-t border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <span>{disclaimer || 'Use Who Knows lookup inside Company or Contact overlays for email-level relationship intelligence.'}</span>
            <span className="font-mono flex items-center gap-1">
              <Maximize2 className="w-3 h-3" /> {nodes.length} nodes · {edges.length} edges
            </span>
          </div>
        </div>

        {/* Node Detail Drawer */}
        {selectedNode && (
          <div className="xl:col-span-1 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 bg-slate-50/60 dark:bg-slate-950/60 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`p-1.5 rounded text-white shrink-0 ${
                    selectedNode.kind === 'colleague' ? 'bg-[#1E3A5F]' : 'bg-[#0F766E]'
                  }`}
                >
                  {selectedNode.kind === 'colleague' ? (
                    <User className="w-3.5 h-3.5" />
                  ) : (
                    <Building2 className="w-3.5 h-3.5" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {selectedNode.label}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {selectedNode.subtitle || (selectedNode.kind === 'colleague' ? 'Internal Colleague' : 'NEXL Company')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close detail drawer"
                onClick={() => setSelectedNodeId(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {emailsVisible && selectedNode.email && (
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate">
                {selectedNode.email}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">Touchpoints</div>
                <div className="font-mono font-semibold text-sm">{selectedNode.totalTouchpoints}</div>
              </div>
              <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">Links</div>
                <div className="font-mono font-semibold text-sm">{selectedNode.connectionsCount}</div>
              </div>
            </div>

            {selectedNode.lastInteractionAt && (
              <div className="text-[11px] text-slate-500">
                Last seen: <span className="font-mono">{formatGstDateTime(selectedNode.lastInteractionAt)}</span>
              </div>
            )}

            {(selectedNode.suggestedThreeEClient || selectedNode.suggestedPartyLink) && (
              <div className="p-2 rounded border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-[11px] text-emerald-800 dark:text-emerald-300 space-y-0.5">
                {selectedNode.suggestedThreeEClient && (
                  <div>3E Client Match: #{selectedNode.suggestedThreeEClient.clientNumber}</div>
                )}
                {selectedNode.suggestedPartyLink && (
                  <div>Intake Party: {selectedNode.suggestedPartyLink.name}</div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Connected Links
              </div>
              <div className="max-h-[220px] overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900">
                {selectedEdges.map((ed) => (
                  <div key={ed.key} className="p-2 text-[11px] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium truncate">
                        {selectedNode.kind === 'colleague' ? ed.companyName : ed.employeeName}
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono">
                        {ed.meetingsCount}M · {ed.activitiesCount}A · {ed.opportunitiesCount}O
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                      {ed.totalTouchpoints}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {selectedNode.kind === 'company' && onSelectCompanyDirectory && (
              <button
                type="button"
                onClick={() => onSelectCompanyDirectory(selectedNode.label)}
                className="w-full py-1.5 text-[11px] font-medium bg-[#1E3A5F] text-white rounded hover:bg-[#162b47]"
              >
                Open in Companies Directory
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Graph #2: Interactive Multi-Currency Pipeline Stage Chart (Click-to-Filter)
// ---------------------------------------------------------------------------

export function NexlPipelineInteractiveChart({
  rows,
  canViewFees,
  onDrillDown,
}: {
  rows: NexlPipelineCurrencyStage[];
  canViewFees: boolean;
  onDrillDown: (filter: { currency: string; status: string }) => void;
}) {
  const currencies = useMemo(
    () => Array.from(new Set(rows.map((r) => r.currencyCode))).sort(),
    [rows]
  );
  const [selectedCurrency, setSelectedCurrency] = useState<string>('');
  const [metric, setMetric] = useState<'count' | 'fee'>('count');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedCurrency && currencies.length > 0) {
      setSelectedCurrency(currencies.includes('USD') ? 'USD' : currencies[0]);
    } else if (selectedCurrency && currencies.length > 0 && !currencies.includes(selectedCurrency)) {
      setSelectedCurrency(currencies[0]);
    }
  }, [currencies, selectedCurrency]);

  const activeRows = useMemo(
    () =>
      rows
        .filter((r) => r.currencyCode === selectedCurrency)
        .sort((a, b) => {
          if (metric === 'fee' && canViewFees) {
            const ba = a.totalCents ? BigInt(a.totalCents) : 0n;
            const bb = b.totalCents ? BigInt(b.totalCents) : 0n;
            return bb > ba ? 1 : bb < ba ? -1 : 0;
          }
          return b.count - a.count;
        }),
    [rows, selectedCurrency, metric, canViewFees]
  );

  const maxCount = Math.max(1, ...activeRows.map((r) => r.count));
  const maxFeeBigInt = activeRows.reduce((acc, r) => {
    const v = r.totalCents ? BigInt(r.totalCents) : 0n;
    return v > acc ? v : acc;
  }, 1n);

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Interactive Pipeline by Stage &amp; Currency
          </h2>
          <p className="text-[11px] text-slate-500">Click any stage bar to filter Opportunities directly</p>
        </div>
        {canViewFees && (
          <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded text-[11px]">
            <button
              type="button"
              onClick={() => setMetric('count')}
              className={`px-2 py-0.5 rounded ${metric === 'count' ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'}`}
            >
              Count
            </button>
            <button
              type="button"
              onClick={() => setMetric('fee')}
              className={`px-2 py-0.5 rounded ${metric === 'fee' ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'}`}
            >
              Fee Total
            </button>
          </div>
        )}
      </div>

      {currencies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {currencies.map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setSelectedCurrency(code)}
              className={`px-2.5 py-0.5 rounded text-[11px] font-mono border transition-colors ${
                selectedCurrency === code
                  ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                  : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {code}
            </button>
          ))}
        </div>
      )}

      {activeRows.length === 0 ? (
        <div className="text-xs text-slate-500 py-4">Sync opportunities to explore interactive pipeline stages.</div>
      ) : (
        <div className="space-y-2.5">
          {activeRows.map((s) => {
            const key = `${s.currencyCode}|${s.statusName}|${s.outcome}`;
            const hovered = hoveredKey === key;
            const pct =
              metric === 'fee' && canViewFees && s.totalCents
                ? Number((BigInt(s.totalCents) * 100n) / maxFeeBigInt)
                : Math.round((s.count / maxCount) * 100);
            const barColor =
              s.outcome.toLowerCase() === 'won'
                ? 'bg-emerald-600 dark:bg-emerald-500'
                : s.outcome.toLowerCase() === 'lost'
                  ? 'bg-slate-400 dark:bg-slate-600'
                  : 'bg-[#1E3A5F] dark:bg-sky-500';
            return (
              <button
                key={key}
                type="button"
                onMouseEnter={() => setHoveredKey(key)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={() => onDrillDown({ currency: s.currencyCode, status: s.statusName })}
                className={`w-full text-left p-1.5 -mx-1.5 rounded transition-colors ${
                  hovered ? 'bg-slate-50 dark:bg-slate-800/70' : ''
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-1 gap-2">
                  <span className="text-slate-700 dark:text-slate-300 truncate">
                    {s.statusName}{' '}
                    <span className="text-slate-400 text-[11px]">({s.outcome})</span>
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {metric === 'fee' && canViewFees && s.formattedTotal
                      ? `${s.formattedTotal} (${s.count})`
                      : `${s.count}${canViewFees && hovered && s.formattedTotal ? ` · ${s.formattedTotal}` : ''}`}
                  </span>
                </div>
                <div className="h-2.5 w-full bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                  <div
                    className={`h-full rounded transition-all duration-200 ${barColor}`}
                    style={{ width: `${Math.max(3, pct)}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Graph #3: Interactive Stacked BD Activity & Meeting Timeline (Month-by-Month)
// ---------------------------------------------------------------------------

export function NexlActivityTimelineChart({
  timeline,
  onDrillDownMonth,
}: {
  timeline: NexlTimelineMonth[];
  onDrillDownMonth: (month: string, focus: 'activities' | 'meetings') => void;
}) {
  const [range, setRange] = useState<'3M' | '6M' | '12M' | 'ALL'>('12M');
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);

  const visible = useMemo(() => {
    if (range === 'ALL') return timeline;
    const n = range === '3M' ? 3 : range === '6M' ? 6 : 12;
    return timeline.slice(-n);
  }, [timeline, range]);

  const maxTotal = Math.max(
    1,
    ...visible.map((m) => m.meetings + m.activities + m.opportunities)
  );
  const hovered = hoveredMonth ? visible.find((m) => m.month === hoveredMonth) ?? null : null;

  const width = 680;
  const height = 210;
  const padL = 34;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const barStep = visible.length > 0 ? plotW / visible.length : plotW;
  const barW = Math.max(8, Math.min(34, barStep * 0.62));

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            BD Activity &amp; Meeting Trend Timeline
          </h2>
          <p className="text-[11px] text-slate-500">
            Click any month bar to inspect Activities &amp; Meetings · Amber diamond marks 2025/26 date QA flags
          </p>
        </div>
        <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded text-[11px]">
          {(['3M', '6M', '12M', 'ALL'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-2 py-0.5 rounded ${
                range === r ? 'bg-white dark:bg-slate-900 font-medium shadow-sm' : 'text-slate-500'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="text-xs text-slate-500 py-8 text-center">
          Sync meetings, activities, or opportunities to view monthly BD trends.
        </div>
      ) : (
        <div className="relative">
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[210px]">
            {/* Gridlines */}
            {[0, 0.5, 1].map((frac) => {
              const y = padT + plotH * (1 - frac);
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    className="text-slate-200 dark:text-slate-800"
                    strokeDasharray={frac === 0 ? undefined : '3 3'}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-slate-400 text-[9px] font-mono"
                  >
                    {Math.round(maxTotal * frac)}
                  </text>
                </g>
              );
            })}

            {/* Stacked Bars */}
            {visible.map((m, idx) => {
              const cx = padL + idx * barStep + barStep / 2;
              const x = cx - barW / 2;
              const hMeet = (m.meetings / maxTotal) * plotH;
              const hAct = (m.activities / maxTotal) * plotH;
              const hOpp = (m.opportunities / maxTotal) * plotH;

              const yMeet = padT + plotH - hMeet;
              const yAct = yMeet - hAct;
              const yOpp = yAct - hOpp;
              const isHov = hoveredMonth === m.month;

              return (
                <g
                  key={m.month}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredMonth(m.month)}
                  onMouseLeave={() => setHoveredMonth(null)}
                  onClick={() => onDrillDownMonth(m.month, m.activities > 0 ? 'activities' : 'meetings')}
                >
                  {isHov && (
                    <rect
                      x={padL + idx * barStep}
                      y={padT}
                      width={barStep}
                      height={plotH}
                      className="fill-slate-100/80 dark:fill-slate-800/40"
                    />
                  )}
                  {hMeet > 0 && <rect x={x} y={yMeet} width={barW} height={hMeet} fill="#1E3A5F" rx={1} />}
                  {hAct > 0 && <rect x={x} y={yAct} width={barW} height={hAct} fill="#0F766E" rx={1} />}
                  {hOpp > 0 && <rect x={x} y={yOpp} width={barW} height={hOpp} fill="#64748B" rx={1} />}
                  {m.anomalyCount > 0 && (
                    <polygon
                      points={`${cx},${yOpp - 11} ${cx + 4},${yOpp - 7} ${cx},${yOpp - 3} ${cx - 4},${yOpp - 7}`}
                      fill="#D97706"
                    />
                  )}
                  {(visible.length <= 12 || idx % Math.ceil(visible.length / 10) === 0) && (
                    <text
                      x={cx}
                      y={height - 12}
                      textAnchor="middle"
                      className="fill-slate-400 text-[9px] font-mono"
                    >
                      {m.month.slice(2)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] text-slate-500">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#1E3A5F] inline-block" /> Meetings
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#0F766E] inline-block" /> Activities
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#64748B] inline-block" /> Opportunities
              </span>
              <span className="flex items-center gap-1">
                <AlertTriangle className="w-3 h-3 text-amber-600" /> Date QA Flag
              </span>
            </div>
            {hovered && (
              <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                {hovered.month}: {hovered.meetings}M · {hovered.activities}A · {hovered.opportunities}O
                {hovered.anomalyCount > 0 ? ` · ${hovered.anomalyCount} QA flag` : ''}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
