import {
  CheckCircle2,
  Database,
  Download,
  Info,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest, type BootstrapPayload, fetchApiBlob, formatGstDateTime } from '../lib/api';
import { areRoleListsEqual, getUserRoles, isExecutiveAssistantJobTitle, normalizeUserRoles, userHasAnyRole } from '../lib/roles';
import { AccessMatrixPanel } from './AccessMatrixPanel';
import { PartnerEaMappingPanel } from './PartnerEaMappingPanel';
import type {
  GroupMemberRole,
  Role,
  SecurityGroup,
  SecurityGroupType,
  UserGroupMembership,
  UserPersona,
} from '../types/domain';

interface RoleCatalogEntry {
  role: Role;
  label: string;
  privileged: boolean;
  description: string;
}

interface DirectoryCandidate {
  id: string;
  name: string;
  email: string;
  office: string;
  practice: string;
  jobTitle?: string;
  role: Role;
  roleLabel: string;
  active: boolean;
  source: 'local_rbac' | 'entra_mirror' | 'elite3e';
}

interface UsersGroupsPayload {
  canManage: boolean;
  allowedEmailDomains: string[];
  roleCatalog: RoleCatalogEntry[];
  users: UserPersona[];
  directoryCandidates?: DirectoryCandidate[];
  groups: SecurityGroup[];
  memberships: UserGroupMembership[];
}

interface EntraSyncStatus {
  configured: boolean;
  hasTenantId: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  usedTenantFallback: boolean;
  tenantIdValidFormat: boolean;
  clientIdValidFormat: boolean;
  missingKeys: string[];
  allowedEmailDomains: string[];
  mirroredCount?: number;
  lastRun?: {
    insertedCount: number;
    updatedCount: number;
    unchangedCount: number;
    sourceCount: number;
    createdAt: string;
  } | null;
}

interface EntraProbeResult {
  ok: boolean;
  checkedAt: string;
  config: EntraSyncStatus;
  tokenAudience: string | null;
  tokenRoles: string[];
  hasUserReadAll: boolean;
  hasGroupReadAll: boolean;
  graphUsersReachable: boolean;
  graphGroupsReachable: boolean;
  sampleUserCount: number;
  error?: string;
}

interface EntraSyncResult {
  dryRun: boolean;
  defaultRole: Role;
  fetchedAt: string;
  sourceUserCount: number;
  guestsIncluded?: number;
  skippedInactive?: number;
  skippedGuests: number;
  skippedOutsideDomain: number;
  linkedGroupsCount: number;
  summary: {
    toCreate: number;
    toUpdate: number;
    unchanged?: number;
    membershipsToAdd: number;
    membershipsToRemove: number;
    blockedDeactivations: number;
  };
  mirroredCount?: number;
  usersToCreate: Array<{ name: string; email: string; office: string; department: string; role: Role }>;
  usersToUpdate: Array<{ name: string; email: string; changes: string[] }>;
  blockedDeactivations: Array<{ email: string; reason: string }>;
  membershipsToAdd: Array<{ groupName: string; email: string }>;
  membershipsToRemove: Array<{ groupId: string; groupName: string; userId: string; email: string }>;
  groupErrors: Array<{ groupName: string; error: string }>;
}

const GROUP_TYPE_LABELS: Record<SecurityGroupType, string> = {
  security: 'Security',
  practice: 'Practice',
  office: 'Office',
  committee: 'Committee',
  compliance: 'Compliance',
  ethical_wall: 'Ethical Wall',
};

const GROUP_TYPE_BADGE: Record<SecurityGroupType, string> = {
  security: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
  compliance: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
  committee: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800',
  practice: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
  office: 'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800',
  ethical_wall: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800',
};

const OFFICE_PRESETS = ['Dubai Onshore', 'DIFC', 'ADGM', 'Riyadh', 'Jeddah', 'London'];

function isPendingSso(entraObjectId?: string): boolean {
  return !entraObjectId || entraObjectId.startsWith('entra-obj-');
}

export function UserGroupManagementView({
  data,
  onRefresh,
}: {
  data: BootstrapPayload;
  onRefresh: () => void;
}) {
  const activeUserId = data.activeUser.id;
  const [payload, setPayload] = useState<UsersGroupsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'users' | 'groups' | 'partner_ea' | 'access_matrix'>('users');

  // User filters
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'pending' | 'inactive'>('all');
  const [officeFilter, setOfficeFilter] = useState<string>('all');

  // Group filters & selection
  const [groupTypeFilter, setGroupTypeFilter] = useState<'all' | SecurityGroupType>('all');
  const [syncingPracticesMode, setSyncingPracticesMode] = useState<'force' | 'delta' | null>(null);
  const [savedPractices, setSavedPractices] = useState<
    Array<{
      practiceCode: string;
      practiceName: string;
      sourceSet: string;
      isActive: boolean;
      syncedAt: string;
    }>
  >([]);
  const [practicesMeta, setPracticesMeta] = useState<{
    lastSyncedAt: string | null;
    lastMode: 'force' | 'delta' | null;
    source: string | null;
    dbTable?: string;
  } | null>(null);
  const [syncingOfficesMode, setSyncingOfficesMode] = useState<'force' | 'delta' | null>(null);
  const [savedOffices, setSavedOffices] = useState<
    Array<{
      officeCode: string;
      officeName: string;
      sourceSet: string;
      isActive: boolean;
      syncedAt: string;
    }>
  >([]);
  const [officesMeta, setOfficesMeta] = useState<{
    lastSyncedAt: string | null;
    lastMode: 'force' | 'delta' | null;
    source: string | null;
    dbTable?: string;
  } | null>(null);
  const [mappingFromAd, setMappingFromAd] = useState(false);
  const [confirmPurgeSeeded, setConfirmPurgeSeeded] = useState(false);
  const [purgingSynthetic, setPurgingSynthetic] = useState(false);
  const [confirmPurgeSynthetic, setConfirmPurgeSynthetic] = useState(false);
  const [purgingSeeded, setPurgingSeeded] = useState(false);
  const [confirmPurgeAll, setConfirmPurgeAll] = useState(false);
  const [purgingAll, setPurgingAll] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);

  // Modals / forms
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [editingUser, setEditingUser] = useState<UserPersona | null>(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [editingGroup, setEditingGroup] = useState<SecurityGroup | null>(null);
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Create user form state
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<Role>('fee_earner');
  const [newUserExtraRoles, setNewUserExtraRoles] = useState<Role[]>([]);
  const [newUserOffice, setNewUserOffice] = useState('Dubai Onshore');
  const [newUserPractice, setNewUserPractice] = useState('Corporate M&A');
  const [newUserDept, setNewUserDept] = useState('Corporate M&A');
  const [newUserManagerId, setNewUserManagerId] = useState('');
  const [newUserGroupIds, setNewUserGroupIds] = useState<string[]>([]);
  const [newUserReason, setNewUserReason] = useState('');

  // Edit user form state
  const [editUserName, setEditUserName] = useState('');
  const [editUserRole, setEditUserRole] = useState<Role>('fee_earner');
  const [editUserExtraRoles, setEditUserExtraRoles] = useState<Role[]>([]);
  const [editUserOffice, setEditUserOffice] = useState('');
  const [editUserPractice, setEditUserPractice] = useState('');
  const [editUserDept, setEditUserDept] = useState('');
  const [editUserManagerId, setEditUserManagerId] = useState('');
  const [editUserMfa, setEditUserMfa] = useState(true);
  const [editUserActive, setEditUserActive] = useState(true);
  const [editUserResetSso, setEditUserResetSso] = useState(false);
  const [editUserReason, setEditUserReason] = useState('');

  // Group form state (shared for create/edit)
  const [grpName, setGrpName] = useState('');
  const [grpDesc, setGrpDesc] = useState('');
  const [grpType, setGrpType] = useState<SecurityGroupType>('security');
  const [grpDefaultRole, setGrpDefaultRole] = useState<string>('');
  const [grpEntraId, setGrpEntraId] = useState('');
  const [grpMfaRequired, setGrpMfaRequired] = useState(true);
  const [grpRestricted, setGrpRestricted] = useState(false);
  const [grpActive, setGrpActive] = useState(true);
  const [grpReason, setGrpReason] = useState('');

  // Add member inline state
  const [addMemberUserId, setAddMemberUserId] = useState('');
  const [addMemberRole, setAddMemberRole] = useState<GroupMemberRole>('member');
  const [addMemberReason, setAddMemberReason] = useState('');

  // Entra ID directory sync state
  const [entraStatus, setEntraStatus] = useState<EntraSyncStatus | null>(null);
  const [entraProbe, setEntraProbe] = useState<EntraProbeResult | null>(null);
  const [entraSyncResult, setEntraSyncResult] = useState<EntraSyncResult | null>(null);
  const [entraDefaultRole, setEntraDefaultRole] = useState<Role>('none');
  const [entraIncludeGuests, setEntraIncludeGuests] = useState(true);
  const [entraNewUsersOnly, setEntraNewUsersOnly] = useState(true);
  const [entraBusy, setEntraBusy] = useState<'test' | 'preview' | 'apply' | 'clear' | null>(null);
  const [confirmApplySync, setConfirmApplySync] = useState(false);
  const [confirmClearSync, setConfirmClearSync] = useState(false);
  const [showEntraSyncDetails, setShowEntraSyncDetails] = useState(false);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, syncStatus, pracRes, offRes] = await Promise.all([
        apiRequest<UsersGroupsPayload>('/api/admin/users-groups', activeUserId),
        apiRequest<EntraSyncStatus>('/api/admin/entra-sync/status', activeUserId).catch(() => null),
        apiRequest<{
          practices: Array<{
            practiceCode: string;
            practiceName: string;
            sourceSet: string;
            isActive: boolean;
            syncedAt: string;
          }>;
          meta: {
            lastSyncedAt: string | null;
            lastMode: 'force' | 'delta' | null;
            source: string | null;
          };
          dbTable: string;
        }>('/api/admin/groups/3e-practices', activeUserId).catch(() => null),
        apiRequest<{
          offices: Array<{
            officeCode: string;
            officeName: string;
            sourceSet: string;
            isActive: boolean;
            syncedAt: string;
          }>;
          meta: {
            lastSyncedAt: string | null;
            lastMode: 'force' | 'delta' | null;
            source: string | null;
          };
          dbTable: string;
        }>('/api/admin/groups/3e-offices', activeUserId).catch(() => null),
      ]);
      setPayload(res);
      if (syncStatus) setEntraStatus(syncStatus);
      if (pracRes) {
        setSavedPractices(pracRes.practices ?? []);
        setPracticesMeta({ ...pracRes.meta, dbTable: pracRes.dbTable });
      }
      if (offRes) {
        setSavedOffices(offRes.offices ?? []);
        setOfficesMeta({ ...offRes.meta, dbTable: offRes.dbTable });
      }
      setSelectedGroupId((prev) =>
        prev && res.groups.some((g) => g.id === prev) ? prev : res.groups[0]?.id ?? null
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [activeUserId]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const roleMap = useMemo(() => {
    const map = new Map<Role, RoleCatalogEntry>();
    for (const r of payload?.roleCatalog ?? []) map.set(r.role, r);
    return map;
  }, [payload]);

  const membershipsByUser = useMemo(() => {
    const map = new Map<string, UserGroupMembership[]>();
    for (const m of payload?.memberships ?? []) {
      const list = map.get(m.userId) ?? [];
      list.push(m);
      map.set(m.userId, list);
    }
    return map;
  }, [payload]);

  const groupMap = useMemo(() => {
    const map = new Map<string, SecurityGroup>();
    for (const g of payload?.groups ?? []) map.set(g.id, g);
    return map;
  }, [payload]);

  const userMap = useMemo(() => {
    const map = new Map<string, UserPersona>();
    for (const u of payload?.users ?? []) map.set(u.id, u);
    return map;
  }, [payload]);

  const offices = useMemo(() => {
    const set = new Set<string>(OFFICE_PRESETS);
    for (const u of payload?.users ?? []) if (u.office) set.add(u.office);
    return Array.from(set).sort();
  }, [payload]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return (payload?.users ?? []).filter((u) => {
      const assignedRoles = getUserRoles(u);
      if (roleFilter === 'none') {
        if (u.role !== 'none' && assignedRoles.length > 0) return false;
      } else if (roleFilter !== 'all' && !assignedRoles.includes(roleFilter as Role)) {
        return false;
      }
      if (statusFilter === 'active' && !u.active) return false;
      if (statusFilter === 'pending' && (u.active || (u.role !== 'none' && assignedRoles.length > 0))) return false;
      if (statusFilter === 'inactive' && u.active) return false;
      if (officeFilter !== 'all' && u.office !== officeFilter) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.practice.toLowerCase().includes(q) ||
        u.office.toLowerCase().includes(q) ||
        u.roleLabel.toLowerCase().includes(q) ||
        (u.role === 'none' && 'none unassigned pending'.includes(q)) ||
        assignedRoles.some((r) => r.toLowerCase().includes(q) || (roleMap.get(r)?.label.toLowerCase().includes(q) ?? false))
      );
    });
  }, [payload, userSearch, roleFilter, statusFilter, officeFilter, roleMap]);

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    return (payload?.groups ?? []).filter((g) => {
      if (groupTypeFilter !== 'all' && g.groupType !== groupTypeFilter) return false;
      if (!q) return true;
      return g.name.toLowerCase().includes(q) || g.description.toLowerCase().includes(q);
    });
  }, [payload, groupTypeFilter, groupSearch]);

  const selectedGroup = useMemo(
    () => (payload?.groups ?? []).find((g) => g.id === selectedGroupId) ?? null,
    [payload, selectedGroupId]
  );

  const selectedGroupMembers = useMemo(
    () => (payload?.memberships ?? []).filter((m) => m.groupId === selectedGroupId),
    [payload, selectedGroupId]
  );

  const availableUsersToAdd = useMemo(() => {
    const existingIds = new Set(selectedGroupMembers.map((m) => m.userId));
    const userById = new Map((payload?.users ?? []).map((u) => [u.id, u]));
    const existingEmails = new Set<string>();
    const existingNames = new Set<string>();
    for (const m of selectedGroupMembers) {
      const existing = userById.get(m.userId);
      const em = existing?.email?.trim().toLowerCase();
      if (em && !em.endsWith('@3e-synced.local')) existingEmails.add(em);
      const nm = existing?.name?.trim().toLowerCase().replace(/\s+/g, ' ');
      if (nm) existingNames.add(nm);
    }
    const rawCandidates: Array<{
      id: string;
      name: string;
      email: string;
      source?: 'local_rbac' | 'entra_mirror' | 'elite3e';
    }> =
      payload?.directoryCandidates && payload.directoryCandidates.length > 0
        ? payload.directoryCandidates
        : (payload?.users ?? []).map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            source: 'local_rbac' as const,
          }));
    const seenIds = new Set<string>();
    const seenEmails = new Set<string>();
    const seenRealNames = new Set<string>();
    const seenSynNames = new Set<string>();
    // Put real-email users before synthetic/empty-email entries when deduplicating
    const ordered = [...rawCandidates].sort((a, b) => {
      const aReal = a.email && !a.email.toLowerCase().endsWith('@3e-synced.local') ? 0 : 1;
      const bReal = b.email && !b.email.toLowerCase().endsWith('@3e-synced.local') ? 0 : 1;
      return aReal - bReal;
    });
    const out: typeof rawCandidates = [];
    for (const u of ordered) {
      if (existingIds.has(u.id) || seenIds.has(u.id)) continue;
      const em = (u.email || '').trim().toLowerCase();
      const isSynthetic = em.endsWith('@3e-synced.local');
      const nm = (u.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (em && !isSynthetic && (existingEmails.has(em) || seenEmails.has(em))) continue;
      if (isSynthetic || !em) {
        if (nm && (existingNames.has(nm) || seenRealNames.has(nm) || seenSynNames.has(nm))) continue;
      }
      seenIds.add(u.id);
      if (em && !isSynthetic) {
        seenEmails.add(em);
        if (nm) seenRealNames.add(nm);
      } else if (nm) {
        seenSynNames.add(nm);
      }
      out.push(isSynthetic ? { ...u, email: '', source: 'elite3e' } : u);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [payload, selectedGroupMembers]);

  const kpis = useMemo(() => {
    const users = payload?.users ?? [];
    const groups = payload?.groups ?? [];
    return {
      totalUsers: users.length,
      activeUsers: users.filter((u) => u.active).length,
      activeGroups: groups.filter((g) => g.active).length,
      pendingSso: users.filter((u) => u.active && isPendingSso(u.entraObjectId)).length,
      privilegedAdmins: users.filter(
        (u) =>
          u.active &&
          userHasAnyRole(u, ['general_counsel', 'it_admin', 'compliance_mlro', 'management_committee'])
      ).length,
    };
  }, [payload]);

  function openEditUser(u: UserPersona) {
    setEditingUser(u);
    setEditUserName(u.name);
    setEditUserRole(u.role);
    setEditUserExtraRoles(getUserRoles(u).filter((r) => r !== u.role));
    setEditUserOffice(u.office);
    setEditUserPractice(u.practice);
    setEditUserDept(u.department);
    setEditUserManagerId(u.managerId ?? '');
    setEditUserMfa(u.mfaVerified);
    setEditUserActive(u.active);
    setEditUserResetSso(false);
    setEditUserReason('');
    setError(null);
    setNotice(null);
  }

  function openCreateGroupModal() {
    setEditingGroup(null);
    setGrpName('');
    setGrpDesc('');
    setGrpType('security');
    setGrpDefaultRole('');
    setGrpEntraId('');
    setGrpMfaRequired(true);
    setGrpRestricted(false);
    setGrpActive(true);
    setGrpReason('');
    setShowCreateGroup(true);
    setError(null);
    setNotice(null);
  }

  function openEditGroupModal(g: SecurityGroup) {
    setEditingGroup(g);
    setGrpName(g.name);
    setGrpDesc(g.description);
    setGrpType(g.groupType);
    setGrpDefaultRole(g.defaultRole ?? '');
    setGrpEntraId(g.entraGroupObjectId ?? '');
    setGrpMfaRequired(g.mfaRequired);
    setGrpRestricted(g.restrictedAccess);
    setGrpActive(g.active);
    setGrpReason('');
    setShowCreateGroup(true);
    setError(null);
    setNotice(null);
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const assignedRoles = normalizeUserRoles(newUserRole, newUserExtraRoles);
      await apiRequest('/api/admin/users', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          role: newUserRole,
          roles: assignedRoles,
          office: newUserOffice,
          practice: newUserPractice,
          department: newUserDept,
          managerId: newUserManagerId || undefined,
          groupIds: newUserGroupIds,
          reason: newUserReason,
        }),
      });
      setShowCreateUser(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserRole('fee_earner');
      setNewUserExtraRoles([]);
      setNewUserOffice('Dubai Onshore');
      setNewUserPractice('Corporate M&A');
      setNewUserDept('Corporate M&A');
      setNewUserManagerId('');
      setNewUserGroupIds([]);
      setNewUserReason('');
      setNotice('User provisioned with pending Microsoft 365 SSO binding and recorded in the audit log.');
      await loadDirectory();
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateUser(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    if (editUserActive && editUserRole === 'none') {
      setError('Assign a valid RBAC role before activating this user account.');
      setBusy(false);
      return;
    }
    try {
      const assignedRoles =
        editUserRole === 'none' ? [] : normalizeUserRoles(editUserRole, editUserExtraRoles);
      await apiRequest(`/api/admin/users/${encodeURIComponent(editingUser.id)}`, activeUserId, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editUserName,
          role: editUserRole,
          roles: assignedRoles,
          office: editUserOffice,
          practice: editUserPractice,
          department: editUserDept,
          managerId: editUserManagerId,
          mfaVerified: editUserMfa,
          active: editUserActive,
          resetEntraBinding: editUserResetSso,
          reason: editUserReason,
        }),
      });
      setEditingUser(null);
      setNotice('User access controls updated and recorded in the audit log.');
      await loadDirectory();
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveGroup(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (editingGroup) {
        await apiRequest(`/api/admin/groups/${encodeURIComponent(editingGroup.id)}`, activeUserId, {
          method: 'PATCH',
          body: JSON.stringify({
            name: grpName,
            description: grpDesc,
            defaultRole: grpDefaultRole,
            entraGroupObjectId: grpEntraId,
            mfaRequired: grpMfaRequired,
            restrictedAccess: grpRestricted,
            active: grpActive,
            reason: grpReason,
          }),
        });
        setNotice(`Security group "${grpName}" updated.`);
      } else {
        const created = await apiRequest<{ group: SecurityGroup }>('/api/admin/groups', activeUserId, {
          method: 'POST',
          body: JSON.stringify({
            name: grpName,
            description: grpDesc,
            groupType: grpType,
            defaultRole: grpDefaultRole,
            entraGroupObjectId: grpEntraId,
            mfaRequired: grpMfaRequired,
            restrictedAccess: grpRestricted,
            reason: grpReason,
          }),
        });
        setSelectedGroupId(created.group.id);
        setNotice(`Security group "${created.group.name}" created.`);
      }
      setShowCreateGroup(false);
      setEditingGroup(null);
      await loadDirectory();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSync3EPractices(mode: 'force' | 'delta') {
    setSyncingPracticesMode(mode);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        modeUsed: 'force' | 'delta';
        source: string;
        warning?: string | null;
        dbSaved: boolean;
        dbTable: string;
        counts: {
          totalFound: number;
          totalSavedInTable: number;
          created: number;
          updated: number;
          skippedExisting: number;
          totalPracticeGroups: number;
        };
      }>('/api/admin/groups/sync-3e-practices', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      setGroupTypeFilter('practice');
      await loadDirectory();
      onRefresh();
      const warnSuffix = res.warning ? ` Note: ${res.warning}` : '';
      const modeLabel = res.modeUsed === 'delta' ? 'Delta' : 'Force';
      setNotice(
        `${modeLabel} synced ${res.counts.totalFound} practice(s) from Elite 3E (${res.source}): ${res.counts.totalSavedInTable} saved in ${res.dbTable}, ${res.counts.created} group(s) added, ${res.counts.updated} updated, ${res.counts.skippedExisting} unchanged. Saved locally${res.dbSaved ? ' and to PostgreSQL' : ''}.${warnSuffix}`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncingPracticesMode(null);
    }
  }

  async function handleSync3EOffices(mode: 'force' | 'delta') {
    setSyncingOfficesMode(mode);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        modeUsed: 'force' | 'delta';
        source: string;
        warning?: string | null;
        dbSaved: boolean;
        dbTable: string;
        counts: {
          totalFound: number;
          totalSavedInTable: number;
          created: number;
          updated: number;
          skippedExisting: number;
          removedOffices?: number;
          officeMembershipsAdded?: number;
          totalOfficeGroups: number;
        };
      }>('/api/admin/groups/sync-3e-offices', activeUserId, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      setGroupTypeFilter('office');
      await loadDirectory();
      onRefresh();
      const warnSuffix = res.warning ? ` Note: ${res.warning}` : '';
      const modeLabel = res.modeUsed === 'delta' ? 'Delta' : 'Force';
      const removedText = res.counts.removedOffices ? `, ${res.counts.removedOffices} non-3E office(s) removed` : '';
      const membersText = res.counts.officeMembershipsAdded ? `, +${res.counts.officeMembershipsAdded} member(s) added from 3E/Entra` : '';
      setNotice(
        `${modeLabel} synced ${res.counts.totalFound} office(s) from Elite 3E (${res.source}): ${res.counts.totalSavedInTable} saved in ${res.dbTable}, ${res.counts.created} group(s) added, ${res.counts.updated} updated, ${res.counts.skippedExisting} unchanged${removedText}${membersText}. Saved locally${res.dbSaved ? ' and to PostgreSQL' : ''}.${warnSuffix}`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncingOfficesMode(null);
    }
  }

  async function handleMapPracticesAndEaFromAd() {
    setMappingFromAd(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        practiceMembershipsAdded: number;
        officeMembershipsAdded?: number;
        eaMembershipsAdded: number;
        eaRolesGranted: number;
        eaCandidatesFound?: number;
        eaTotalMembers?: number;
        eaSyncWarning?: string;
        usersProvisioned: number;
        matchedUsersCount: number;
        dbSaved: boolean;
      }>('/api/admin/groups/sync-practices-ea-from-ad', activeUserId, {
        method: 'POST',
      });
      await loadDirectory();
      onRefresh();
      const eaSummary =
        res.eaTotalMembers !== undefined
          ? `+${res.eaMembershipsAdded} new EA (${res.eaTotalMembers} total in Executive Assistants, ${res.eaCandidatesFound ?? 0} matched)`
          : `+${res.eaMembershipsAdded} Executive Assistant/Assistance group member(s)`;
      const msg = `Mapped from AD & 3E: +${res.practiceMembershipsAdded} practice membership(s) (multi-practice preserved), +${res.officeMembershipsAdded ?? 0} office member(s), ${eaSummary}, ${res.eaRolesGranted} EA role(s) assigned${res.usersProvisioned > 0 ? `, ${res.usersProvisioned} user(s) provisioned` : ''}.${res.dbSaved ? ' Saved to PostgreSQL.' : ' PostgreSQL save incomplete.'}`;
      if (res.eaSyncWarning) {
        setError(`${msg} Warning: ${res.eaSyncWarning}`);
      } else {
        setNotice(msg);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setMappingFromAd(false);
    }
  }

  async function handleDeleteGroup(groupId: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/groups/${encodeURIComponent(groupId)}`, activeUserId, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Removed by administrator via User & Group Management' }),
      });
      setConfirmDeleteGroupId(null);
      setNotice('Custom security group deleted and audited.');
      await loadDirectory();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedGroup || !addMemberUserId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/groups/${encodeURIComponent(selectedGroup.id)}/members`, activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          userId: addMemberUserId,
          memberRole: addMemberRole,
          reason: addMemberReason,
        }),
      });
      setAddMemberUserId('');
      setAddMemberRole('member');
      setAddMemberReason('');
      setNotice(`Member assigned to "${selectedGroup.name}".`);
      await loadDirectory();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveMember(groupId: string, userId: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(
        `/api/admin/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
        activeUserId,
        {
          method: 'DELETE',
          body: JSON.stringify({ reason: 'Removed via User & Group Management' }),
        }
      );
      setNotice('Member removed from security group.');
      await loadDirectory();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestEntraConnection() {
    setEntraBusy('test');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<EntraProbeResult>('/api/admin/entra-sync/test', activeUserId, {
        method: 'POST',
      });
      setEntraProbe(res);
      setEntraStatus(res.config);
      if (res.ok) {
        setNotice('Microsoft Graph connection verified.');
      } else {
        setError(res.error || 'Entra ID connection test failed.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEntraBusy(null);
    }
  }

  async function handleRunEntraSync(dryRun: boolean) {
    setEntraBusy(dryRun ? 'preview' : 'apply');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<EntraSyncResult>('/api/admin/entra-sync/sync', activeUserId, {
        method: 'POST',
        body: JSON.stringify({
          dryRun,
          defaultRole: entraDefaultRole,
          includeAuthorizedGuests: entraIncludeGuests,
          newUsersOnly: entraNewUsersOnly,
        }),
      });
      setEntraSyncResult(res);
      setConfirmApplySync(false);
      if (dryRun) {
        setNotice('Entra ID dry run complete.');
      } else {
        setNotice(
          res.groupErrors.length > 0
            ? 'Entra ID sync applied with warnings.'
            : 'Entra ID sync applied.'
        );
        await loadDirectory();
        onRefresh();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEntraBusy(null);
    }
  }

  async function handleClearEntraSync() {
    setEntraBusy('clear');
    setError(null);
    setNotice(null);
    try {
      await apiRequest<{
        ok: boolean;
        deletedUsers: number;
        keptReferencedUsers: number;
        removedMemberships: number;
      }>('/api/admin/entra-sync/clear', activeUserId, {
        method: 'POST',
      });
      setConfirmClearSync(false);
      setEntraSyncResult(null);
      setShowEntraSyncDetails(false);
      setNotice('Previous Entra ID sync cleared.');
      await loadDirectory();
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEntraBusy(null);
    }
  }

  async function handlePurgeSeededIntakes() {
    setPurgingSeeded(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        dbSaved: boolean;
        removedRequests: number;
        removedWalls: number;
        removedMlroCases: number;
        removedRenewals: number;
        remainingRequests: number;
        remainingPreview?: Array<{
          id: string;
          referenceNumber: string;
          title: string;
          requesterId: string;
          responsiblePartnerId: string;
        }>;
      }>('/api/admin/requests/purge-seeded', activeUserId, {
        method: 'POST',
      });
      setConfirmPurgeSeeded(false);
      await loadDirectory();
      onRefresh();
      const preview =
        res.remainingPreview && res.remainingPreview.length > 0
          ? ` Remaining: ${res.remainingPreview.map((r) => `${r.id} (${r.referenceNumber} · owner=${r.requesterId} · partner=${r.responsiblePartnerId})`).join(', ')}.`
          : '';
      setNotice(
        `Deleted ${res.removedRequests} seeded/synthetic intake(s) (walls: ${res.removedWalls}, MLRO: ${res.removedMlroCases}, renewals: ${res.removedRenewals}). ${res.remainingRequests} intake(s) remain${res.dbSaved ? ' - PostgreSQL cleaned.' : ' locally.'}${preview}`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPurgingSeeded(false);
    }
  }

  async function handlePurgeAllIntakes() {
    setPurgingAll(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        dbSaved: boolean;
        removedRequests: number;
        removedWalls: number;
        removedMlroCases: number;
        removedRenewals: number;
        remainingRequests: number;
      }>('/api/admin/requests/purge-all', activeUserId, {
        method: 'POST',
      });
      setConfirmPurgeAll(false);
      await loadDirectory();
      onRefresh();
      setNotice(
        `Deleted ${res.removedRequests} intake(s) (walls: ${res.removedWalls}, MLRO: ${res.removedMlroCases}, renewals: ${res.removedRenewals}). ${res.remainingRequests} intake(s) remain${res.dbSaved ? ' - PostgreSQL cleared.' : ' locally.'}`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPurgingAll(false);
    }
  }

  async function handlePurgeSyntheticUsers() {
    setPurgingSynthetic(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        dbSaved: boolean;
        removedUsers: number;
        removedMemberships: number;
        removedMappings: number;
        remainingUsers: number;
      }>('/api/admin/users/purge-synthetic', activeUserId, {
        method: 'POST',
      });
      setConfirmPurgeSynthetic(false);
      await loadDirectory();
      onRefresh();
      setNotice(
        `Removed ${res.removedUsers} @hourani-synthetic.ae user(s) (memberships: ${res.removedMemberships}, Partner–EA links: ${res.removedMappings}). ${res.remainingUsers} user(s) remain${res.dbSaved ? ' - PostgreSQL cleaned.' : ' locally.'}`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPurgingSynthetic(false);
    }
  }

  const canManage = payload?.canManage ?? false;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Users &amp; Security Groups
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Manage firm identities, role-based access control, Entra ID bindings, and ethical-wall or compliance groups.
            {!canManage && payload && (
              <span className="ml-2 inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                <Lock className="w-3 h-3" /> Read-only view
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={async () => {
              try {
                const { blob } = await fetchApiBlob('/api/docs/reference-guide.pdf', activeUserId);
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'Hourani-Platform-Reference-Guide.pdf';
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);
              } catch (err) {
                setError((err as Error).message || 'Could not download reference guide PDF.');
              }
            }}
            className="px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Reference Guide (PDF)</span>
          </button>
          <button
            type="button"
            onClick={() => void loadDirectory()}
            className="px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {canManage && (
            confirmPurgeSeeded ? (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-2 py-1">
                <span className="text-[11px] font-medium text-rose-800 dark:text-rose-200">
                  Delete seeded req-001..005?
                </span>
                <button
                  type="button"
                  disabled={purgingSeeded}
                  onClick={() => void handlePurgeSeededIntakes()}
                  className="px-2 py-1 text-[11px] font-medium rounded bg-rose-700 text-white hover:bg-rose-800 disabled:opacity-50"
                >
                  {purgingSeeded ? 'Deleting...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  disabled={purgingSeeded}
                  onClick={() => setConfirmPurgeSeeded(false)}
                  className="px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmPurgeSeeded(true)}
                className="px-3 py-2 text-xs font-medium rounded-md border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Seeded Intakes</span>
              </button>
            )
          )}
          {canManage && (
            confirmPurgeAll ? (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-rose-400 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/50 px-2 py-1">
                <span className="text-[11px] font-medium text-rose-900 dark:text-rose-200">
                  Delete ALL intakes from PostgreSQL?
                </span>
                <button
                  type="button"
                  disabled={purgingAll}
                  onClick={() => void handlePurgeAllIntakes()}
                  className="px-2 py-1 text-[11px] font-medium rounded bg-rose-800 text-white hover:bg-rose-900 disabled:opacity-50"
                >
                  {purgingAll ? 'Deleting...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  disabled={purgingAll}
                  onClick={() => setConfirmPurgeAll(false)}
                  className="px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmPurgeAll(true)}
                className="px-3 py-2 text-xs font-medium rounded-md border border-rose-300 dark:border-rose-700 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-950/50 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete All Intakes</span>
              </button>
            )
          )}
          {canManage && (
            confirmPurgeSynthetic ? (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-2 py-1">
                <span className="text-[11px] font-medium text-rose-800 dark:text-rose-200">
                  Remove all @hourani-synthetic.ae users?
                </span>
                <button
                  type="button"
                  disabled={purgingSynthetic}
                  onClick={() => void handlePurgeSyntheticUsers()}
                  className="px-2 py-1 text-[11px] font-medium rounded bg-rose-700 text-white hover:bg-rose-800 disabled:opacity-50"
                >
                  {purgingSynthetic ? 'Removing...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  disabled={purgingSynthetic}
                  onClick={() => setConfirmPurgeSynthetic(false)}
                  className="px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmPurgeSynthetic(true)}
                className="px-3 py-2 text-xs font-medium rounded-md border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove Synthetic Users</span>
              </button>
            )
          )}
          {canManage && subTab === 'users' && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
                setShowCreateUser(true);
              }}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162b47] flex items-center gap-1.5"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Provision User</span>
            </button>
          )}
          {canManage && subTab === 'groups' && (
            <button
              type="button"
              onClick={openCreateGroupModal}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162b47] flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Group</span>
            </button>
          )}
        </div>
      </div>

      {/* Banners */}
      {error && (
        <div className="p-3 rounded-md bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error" className="text-red-500 hover:text-red-700">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-md bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice" className="text-emerald-600 hover:text-emerald-800">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'Total Users', value: kpis.totalUsers, icon: Users },
          { label: 'Active Accounts', value: kpis.activeUsers, icon: UserCheck },
          { label: 'Active Groups', value: kpis.activeGroups, icon: Shield },
          { label: 'Pending SSO Binding', value: kpis.pendingSso, icon: KeyRound },
          { label: 'Privileged Roles', value: kpis.privilegedAdmins, icon: ShieldAlert },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span>{item.label}</span>
                <Icon className="w-3.5 h-3.5 text-slate-400" />
              </div>
              <div className="mt-1.5 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {item.value}
              </div>
            </div>
          );
        })}
      </div>

      {/* Microsoft 365 / Entra ID Directory Sync */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Microsoft 365 / Entra ID Directory Sync
              </span>
              {entraStatus && (
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-medium ${
                    entraStatus.configured
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                  }`}
                >
                  {entraStatus.configured ? 'Secrets Configured' : 'Incomplete Secrets'}
                </span>
              )}
              {entraProbe && (
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-medium ${
                    entraProbe.ok
                      ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800'
                      : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                  }`}
                >
                  {entraProbe.ok ? 'Graph Connected' : 'Connection Failed'}
                </span>
              )}
              {(entraSyncResult || entraStatus?.lastRun) && (
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-medium ${
                    entraSyncResult
                      ? entraSyncResult.groupErrors.length > 0
                        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                        : entraSyncResult.dryRun
                          ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                  }`}
                >
                  {entraSyncResult
                    ? entraSyncResult.dryRun
                      ? 'Preview Ready'
                      : entraSyncResult.groupErrors.length > 0
                        ? 'Synced (Warnings)'
                        : 'Synced'
                    : 'Synced'}
                </span>
              )}
              {(entraProbe ||
                entraSyncResult ||
                entraStatus?.lastRun ||
                (typeof entraStatus?.mirroredCount === 'number' && entraStatus.mirroredCount > 0)) && (
                <button
                  type="button"
                  onClick={() => setShowEntraSyncDetails((v) => !v)}
                  aria-expanded={showEntraSyncDetails}
                  aria-label="Toggle Entra ID sync details"
                  title="View sync log details"
                  className={`inline-flex items-center justify-center w-5 h-5 rounded-full border transition-colors ${
                    showEntraSyncDetails
                      ? 'bg-[#1E3A5F] text-white border-[#1E3A5F] dark:bg-sky-500 dark:border-sky-500'
                      : 'bg-slate-50 text-slate-500 border-slate-200 hover:text-slate-800 hover:border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:text-white'
                  }`}
                >
                  <Info className="w-3 h-3" />
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {entraStatus && !entraStatus.configured
                ? `Missing or invalid server secret(s): ${entraStatus.missingKeys.length > 0 ? entraStatus.missingKeys.join(', ') : 'Tenant/Client ID must be valid GUIDs'}.`
                : 'New M365 users are synced as Inactive until an admin assigns a role and activates them. Existing roles and access remain intact.'}
            </p>
          </div>

          {canManage && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <select
                value={entraDefaultRole}
                onChange={(e) => setEntraDefaultRole(e.target.value as Role)}
                aria-label="Default role for newly synced users"
                className="px-2.5 py-1.5 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
              >
                <option value="none">New users: None (Inactive)</option>
                <option value="requester">New users: Requester</option>
                <option value="fee_earner">New users: Fee Earner</option>
                <option value="read_only_auditor">New users: Auditor</option>
              </select>
              <label
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 cursor-pointer select-none"
                title={
                  entraStatus?.allowedEmailDomains?.length
                    ? `Include active guest accounts matching: ${entraStatus.allowedEmailDomains.join(', ')}`
                    : 'Include active guest accounts matching M365_ALLOWED_EMAIL_DOMAIN'
                }
              >
                <input
                  type="checkbox"
                  checked={entraIncludeGuests}
                  onChange={(e) => setEntraIncludeGuests(e.target.checked)}
                  className="rounded border-slate-300 text-[#1E3A5F] focus:ring-[#1E3A5F]"
                />
                <span>Allowlisted guests</span>
              </label>
              <label
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 cursor-pointer select-none"
                title="Only insert brand-new M365 users. Existing local profiles, assigned roles, and intake-gate permissions are never modified."
              >
                <input
                  type="checkbox"
                  checked={entraNewUsersOnly}
                  onChange={(e) => setEntraNewUsersOnly(e.target.checked)}
                  className="rounded border-emerald-400 text-emerald-700 focus:ring-emerald-600"
                />
                <span>New users only</span>
              </label>
              <button
                type="button"
                disabled={entraBusy !== null}
                onClick={() => void handleTestEntraConnection()}
                className="px-3 py-1.5 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                {entraBusy === 'test' ? 'Testing...' : 'Test Connection'}
              </button>
              <button
                type="button"
                disabled={entraBusy !== null || !entraStatus?.configured}
                onClick={() => void handleRunEntraSync(true)}
                className="px-3 py-1.5 text-[11px] font-medium rounded-md border border-[#1E3A5F]/40 text-[#1E3A5F] dark:text-sky-300 dark:border-sky-600 hover:bg-[#1E3A5F]/5 disabled:opacity-50"
              >
                {entraBusy === 'preview' ? 'Scanning...' : 'Preview (Dry Run)'}
              </button>
              {confirmApplySync ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={entraBusy !== null}
                    onClick={() => void handleRunEntraSync(false)}
                    className="px-3 py-1.5 text-[11px] font-medium rounded-md bg-[#1E3A5F] text-white hover:bg-[#162b47] disabled:opacity-50"
                  >
                    {entraBusy === 'apply' ? 'Syncing...' : 'Confirm Apply'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmApplySync(false)}
                    className="px-2 py-1.5 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={entraBusy !== null || !entraStatus?.configured}
                  onClick={() => {
                    setConfirmClearSync(false);
                    setConfirmApplySync(true);
                  }}
                  className="px-3 py-1.5 text-[11px] font-medium rounded-md bg-[#1E3A5F] text-white hover:bg-[#162b47] disabled:opacity-50"
                >
                  Sync Now
                </button>
              )}
              {confirmClearSync ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={entraBusy !== null}
                    onClick={() => void handleClearEntraSync()}
                    className="px-3 py-1.5 text-[11px] font-medium rounded-md bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {entraBusy === 'clear' ? 'Clearing...' : 'Confirm Clear'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearSync(false)}
                    className="px-2 py-1.5 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={entraBusy !== null}
                  onClick={() => {
                    setConfirmApplySync(false);
                    setConfirmClearSync(true);
                  }}
                  className="px-3 py-1.5 text-[11px] font-medium rounded-md border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50"
                >
                  Clear Old Sync
                </button>
              )}
            </div>
          )}
        </div>

        {showEntraSyncDetails && (
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5 text-[11px]">
            {entraStatus?.configured &&
              typeof entraStatus.mirroredCount === 'number' &&
              entraStatus.mirroredCount > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Local Mirror:
                  </span>
                  <span>{entraStatus.mirroredCount} mirrored locally</span>
                  {entraStatus.lastRun && (
                    <>
                      <span>Last run {formatGstDateTime(entraStatus.lastRun.createdAt)}</span>
                      <span>+{entraStatus.lastRun.insertedCount} new</span>
                      <span>{entraStatus.lastRun.updatedCount} updated</span>
                      <span>{entraStatus.lastRun.unchangedCount} unchanged</span>
                    </>
                  )}
                </div>
              )}

            {entraProbe && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-950/60">
                  <span className="text-slate-500">Users API: </span>
                  <span className={entraProbe.graphUsersReachable ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-rose-700 dark:text-rose-400 font-medium'}>
                    {entraProbe.graphUsersReachable ? 'Reachable' : 'Denied/Error'}
                  </span>
                </div>
                <div className="px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-950/60">
                  <span className="text-slate-500">Groups API: </span>
                  <span className={entraProbe.graphGroupsReachable ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-400 font-medium'}>
                    {entraProbe.graphGroupsReachable ? 'Reachable' : 'Not granted'}
                  </span>
                </div>
                <div className="col-span-2 px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-950/60 truncate" title={entraProbe.tokenRoles.join(', ')}>
                  <span className="text-slate-500">Token Roles: </span>
                  <span className="font-mono text-[10px] text-slate-800 dark:text-slate-200">
                    {entraProbe.tokenRoles.length > 0 ? entraProbe.tokenRoles.join(', ') : 'None'}
                  </span>
                </div>
              </div>
            )}

            {entraSyncResult && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-3 text-slate-700 dark:text-slate-300">
                  <span className="font-semibold">
                    {entraSyncResult.dryRun ? 'Dry-Run Preview' : 'Last Sync Applied'} ({formatGstDateTime(entraSyncResult.fetchedAt)}):
                  </span>
                  <span>{entraSyncResult.sourceUserCount} active M365 users scanned</span>
                  {(entraSyncResult.guestsIncluded ?? 0) > 0 && (
                    <span>{entraSyncResult.guestsIncluded} allowlisted guest(s) included</span>
                  )}
                  <span>+{entraSyncResult.summary.toCreate} new</span>
                  <span>{entraSyncResult.summary.toUpdate} updated</span>
                  {typeof entraSyncResult.summary.unchanged === 'number' && (
                    <span>{entraSyncResult.summary.unchanged} unchanged (skipped)</span>
                  )}
                  <span>+{entraSyncResult.summary.membershipsToAdd} / -{entraSyncResult.summary.membershipsToRemove} group links</span>
                  {(entraSyncResult.skippedInactive ?? 0) > 0 && <span>{entraSyncResult.skippedInactive} inactive skipped</span>}
                  {entraSyncResult.skippedGuests > 0 && <span>{entraSyncResult.skippedGuests} guest(s) skipped</span>}
                  {entraSyncResult.skippedOutsideDomain > 0 && <span>{entraSyncResult.skippedOutsideDomain} outside domain</span>}
                </div>
                {entraSyncResult.groupErrors.length > 0 && (
                  <div className="text-amber-700 dark:text-amber-400">
                    Group read warnings: {entraSyncResult.groupErrors.map((g) => `${g.groupName} (${g.error})`).join('; ')}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sub-tabs */}
      <div className="border-b border-slate-200 dark:border-slate-800 flex items-center gap-6">
        <button
          type="button"
          onClick={() => setSubTab('users')}
          className={`pb-2.5 text-xs font-medium border-b-2 transition-colors ${
            subTab === 'users'
              ? 'border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-300 dark:border-sky-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Users Directory ({payload?.users.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('groups')}
          className={`pb-2.5 text-xs font-medium border-b-2 transition-colors ${
            subTab === 'groups'
              ? 'border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-300 dark:border-sky-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Security &amp; Access Groups ({payload?.groups.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('partner_ea')}
          className={`pb-2.5 text-xs font-medium border-b-2 transition-colors ${
            subTab === 'partner_ea'
              ? 'border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-300 dark:border-sky-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Partner–EA Mappings ({(data.partnerEaMappings ?? []).filter((m) => m.status === 'active').length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('access_matrix')}
          className={`pb-2.5 text-xs font-medium border-b-2 transition-colors ${
            subTab === 'access_matrix'
              ? 'border-[#1E3A5F] text-[#1E3A5F] dark:text-sky-300 dark:border-sky-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Access Matrix
        </button>
      </div>

      {/* ACCESS MATRIX */}
      {subTab === 'access_matrix' && (
        <AccessMatrixPanel
          activeUserId={activeUserId}
          personas={data.personas}
          onChanged={onRefresh}
        />
      )}

      {/* PARTNER-EA MAPPINGS */}
      {subTab === 'partner_ea' && (
        <PartnerEaMappingPanel activeUserId={activeUserId} onChanged={onRefresh} />
      )}

      {/* USERS DIRECTORY */}
      {subTab === 'users' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search name, email, role, practice..."
                className="w-full pl-8 pr-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by role"
              className="px-2.5 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="all">All Roles</option>
              <option value="none">No Role (Unassigned)</option>
              {(payload?.roleCatalog ?? []).map((r) => (
                <option key={r.role} value={r.role}>
                  {r.label}
                </option>
              ))}
            </select>
            <select
              value={officeFilter}
              onChange={(e) => setOfficeFilter(e.target.value)}
              aria-label="Filter by office"
              className="px-2.5 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="all">All Offices</option>
              {offices.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'pending' | 'inactive')}
              aria-label="Filter by status"
              className="px-2.5 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="pending">Pending Activation</option>
              <option value="inactive">Inactive / Deactivated</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">User</th>
                  <th className="py-2.5 px-3">RBAC Role</th>
                  <th className="py-2.5 px-3">Office / Practice</th>
                  <th className="py-2.5 px-3">Groups</th>
                  <th className="py-2.5 px-3">SSO &amp; MFA</th>
                  <th className="py-2.5 px-3">Status</th>
                  {canManage && <th className="py-2.5 px-4 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loading && !payload && (
                  <tr>
                    <td colSpan={canManage ? 7 : 6} className="py-8 text-center text-slate-400">
                      Loading directory...
                    </td>
                  </tr>
                )}
                {!loading && filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={canManage ? 7 : 6} className="py-8 text-center text-slate-400">
                      No users match the selected filters.
                    </td>
                  </tr>
                )}
                {filteredUsers.map((u) => {
                  const userMemberships = membershipsByUser.get(u.id) ?? [];
                  const pending = isPendingSso(u.entraObjectId);
                  const roleMeta = roleMap.get(u.role);
                  const assignedRoles = getUserRoles(u);
                  const extraRoles = assignedRoles.filter((r) => r !== u.role);
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{u.name}</div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{u.email}</div>
                        {u.jobTitle && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                            <span>{u.jobTitle}</span>
                            {isExecutiveAssistantJobTitle(u.jobTitle) && !u.roleManuallyOverridden && (
                              <span className="px-1.5 py-0.2 rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-mono">
                                Auto-assigned
                              </span>
                            )}
                            {u.roleManuallyOverridden && (
                              <span className="px-1.5 py-0.2 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-mono">
                                Manual Override
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{u.roleLabel}</div>
                        <div
                          className={`text-[10px] font-mono ${
                            u.role === 'none'
                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {u.role === 'none' ? 'none · Pending role assignment' : u.role}
                          {roleMeta?.privileged && ' · Privileged'}
                        </div>
                        {extraRoles.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {extraRoles.slice(0, 3).map((er) => (
                              <span
                                key={er}
                                title={roleMap.get(er)?.label ?? er}
                                className="px-1.5 py-0.5 rounded border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-[10px] font-mono text-sky-800 dark:text-sky-300"
                              >
                                +{er}
                              </span>
                            ))}
                            {extraRoles.length > 3 && (
                              <span
                                title={extraRoles.slice(3).map((er) => roleMap.get(er)?.label ?? er).join(', ')}
                                className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300"
                              >
                                +{extraRoles.length - 3} more
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-800 dark:text-slate-200">{u.office}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{u.practice}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-700 dark:text-slate-300">
                          {userMemberships.length === 0 ? (
                            <span className="text-slate-400">None</span>
                          ) : (
                            <span title={userMemberships.map((m) => groupMap.get(m.groupId)?.name ?? m.groupId).join(', ')}>
                              {userMemberships.length} group{userMemberships.length === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        {userMemberships.length > 0 && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                            {userMemberships
                              .slice(0, 2)
                              .map((m) => groupMap.get(m.groupId)?.name ?? m.groupId)
                              .join(', ')}
                            {userMemberships.length > 2 ? ` +${userMemberships.length - 2}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className={pending ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-emerald-700 dark:text-emerald-400'}>
                          {pending ? 'Pending first sign-in' : 'Bound'}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          MFA: {u.mfaVerified ? 'Verified' : 'Required'}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded border text-[10px] font-medium ${
                            u.active
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                              : u.role === 'none'
                                ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                : 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                          }`}
                        >
                          {u.active ? 'Active' : u.role === 'none' ? 'Pending Activation' : 'Deactivated'}
                        </span>
                      </td>
                      {canManage && (
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => openEditUser(u)}
                            className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Manage
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {payload && payload.allowedEmailDomains.length > 0 && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Authorized firm domain policy: <span className="font-mono text-slate-700 dark:text-slate-300">{payload.allowedEmailDomains.join(', ')}</span>
            </div>
          )}
        </div>
      )}

      {/* SECURITY & ACCESS GROUPS */}
      {subTab === 'groups' && (
        <div className="space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left group list */}
          <div className="lg:col-span-5 space-y-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder="Search security groups..."
                className="w-full pl-8 pr-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'security', 'compliance', 'committee', 'practice', 'office', 'ethical_wall'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setGroupTypeFilter(t)}
                    className={`px-2.5 py-1 text-[11px] rounded border transition-colors ${
                      groupTypeFilter === t
                        ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {t === 'all' ? 'All' : GROUP_TYPE_LABELS[t]}
                  </button>
                ))}
              </div>
              {canManage && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-2.5 py-2">
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      <span className="font-medium text-slate-800 dark:text-slate-200">3E Practices:</span>{' '}
                      {savedPractices.length} saved
                      {practicesMeta?.lastSyncedAt && (
                        <span className="font-mono text-[10px] text-slate-500">
                          {' '}· {practicesMeta.lastMode === 'delta' ? 'Delta' : 'Force'} {formatGstDateTime(practicesMeta.lastSyncedAt)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={syncingPracticesMode !== null}
                        onClick={() => void handleSync3EPractices('delta')}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        {syncingPracticesMode === 'delta' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        Delta Sync
                      </button>
                      <button
                        type="button"
                        disabled={syncingPracticesMode !== null}
                        onClick={() => void handleSync3EPractices('force')}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-[#1E3A5F] bg-[#1E3A5F] text-white hover:bg-[#162C49] disabled:opacity-50 whitespace-nowrap"
                      >
                        {syncingPracticesMode === 'force' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Database className="w-3 h-3" />
                        )}
                        Force Sync
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-2.5 py-2">
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      <span className="font-medium text-slate-800 dark:text-slate-200">3E Offices:</span>{' '}
                      {savedOffices.length} saved
                      {officesMeta?.lastSyncedAt && (
                        <span className="font-mono text-[10px] text-slate-500">
                          {' '}· {officesMeta.lastMode === 'delta' ? 'Delta' : 'Force'} {formatGstDateTime(officesMeta.lastSyncedAt)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={syncingOfficesMode !== null}
                        onClick={() => void handleSync3EOffices('delta')}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        {syncingOfficesMode === 'delta' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        Delta Sync
                      </button>
                      <button
                        type="button"
                        disabled={syncingOfficesMode !== null}
                        onClick={() => void handleSync3EOffices('force')}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-[#1E3A5F] bg-[#1E3A5F] text-white hover:bg-[#162C49] disabled:opacity-50 whitespace-nowrap"
                      >
                        {syncingOfficesMode === 'force' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Database className="w-3 h-3" />
                        )}
                        Force Sync
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-2.5 py-2">
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      <span className="font-medium text-slate-800 dark:text-slate-200">AD &amp; 3E Auto-Map:</span>{' '}
                      Practices (incl. M&amp;A), Offices (3E/Entra) &amp; EA Group
                    </div>
                    <button
                      type="button"
                      disabled={mappingFromAd}
                      onClick={() => void handleMapPracticesAndEaFromAd()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      {mappingFromAd ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Users className="w-3 h-3" />
                      )}
                      Map Practices &amp; EAs from AD
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1">
              {filteredGroups.map((g) => {
                const count = (payload?.memberships ?? []).filter((m) => m.groupId === g.id).length;
                const active = g.id === selectedGroupId;
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => {
                      setSelectedGroupId(g.id);
                      setConfirmDeleteGroupId(null);
                    }}
                    className={`w-full text-left p-3.5 rounded-lg border transition-colors ${
                      active
                        ? 'border-[#1E3A5F] bg-[#1E3A5F]/5 dark:bg-sky-950/30 dark:border-sky-500'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-xs text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          <span className="truncate">{g.name}</span>
                          {g.isSystem && <Lock className="w-3 h-3 text-slate-400 shrink-0" />}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5">
                          {g.description || 'No description'}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                        {count}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${GROUP_TYPE_BADGE[g.groupType]}`}>
                        {GROUP_TYPE_LABELS[g.groupType]}
                      </span>
                      {g.restrictedAccess && (
                        <span className="px-1.5 py-0.5 rounded border text-[10px] font-medium bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800">
                          Restricted
                        </span>
                      )}
                      {!g.active && (
                        <span className="px-1.5 py-0.5 rounded border text-[10px] font-medium bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700">
                          Inactive
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
              {filteredGroups.length === 0 && (
                <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-700 rounded-lg">
                  No groups match this filter.
                </div>
              )}
            </div>
          </div>

          {/* Right detail panel */}
          <div className="lg:col-span-7">
            {!selectedGroup ? (
              <div className="p-10 text-center text-xs text-slate-400 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                Select a group to inspect policies and members.
              </div>
            ) : (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
                <div className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                          {selectedGroup.name}
                        </h2>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${GROUP_TYPE_BADGE[selectedGroup.groupType]}`}>
                          {GROUP_TYPE_LABELS[selectedGroup.groupType]}
                        </span>
                        {selectedGroup.isSystem && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-medium bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                            <Lock className="w-2.5 h-2.5" /> System Protected
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {selectedGroup.description || 'No description provided.'}
                      </p>
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditGroupModal(selectedGroup)}
                          className="px-2.5 py-1.5 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Edit
                        </button>
                        {!selectedGroup.isSystem && (
                          confirmDeleteGroupId === selectedGroup.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDeleteGroup(selectedGroup.id)}
                                className="px-2.5 py-1.5 text-[11px] font-medium rounded bg-red-600 text-white hover:bg-red-700"
                              >
                                Confirm Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteGroupId(null)}
                                className="px-2 py-1.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteGroupId(selectedGroup.id)}
                              aria-label="Delete group"
                              className="p-1.5 rounded border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-[11px]">
                    <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                      <div className="text-slate-500 dark:text-slate-400">Default Role</div>
                      <div className="font-mono text-slate-800 dark:text-slate-200 mt-0.5 truncate">
                        {selectedGroup.defaultRole ?? 'None'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                      <div className="text-slate-500 dark:text-slate-400">MFA Policy</div>
                      <div className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                        {selectedGroup.mfaRequired ? 'Required' : 'Standard'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                      <div className="text-slate-500 dark:text-slate-400">Restricted Approval</div>
                      <div className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                        {selectedGroup.restrictedAccess ? 'Audit Reason Req.' : 'Standard'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                      <div className="text-slate-500 dark:text-slate-400">Entra Object ID</div>
                      <div className="font-mono text-[10px] text-slate-800 dark:text-slate-200 mt-0.5 truncate" title={selectedGroup.entraGroupObjectId ?? ''}>
                        {selectedGroup.entraGroupObjectId || 'Unlinked'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Add Member Form */}
                {canManage && (
                  <form onSubmit={(e) => void handleAddMember(e)} className="p-5 bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                      Add Member to {selectedGroup.name}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <select
                        value={addMemberUserId}
                        onChange={(e) => setAddMemberUserId(e.target.value)}
                        required
                        className="sm:col-span-5 px-2.5 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      >
                        <option value="">Select user ({availableUsersToAdd.length} available)...</option>
                        {availableUsersToAdd.map((u) => {
                          const displayEmail =
                            u.email && !u.email.toLowerCase().endsWith('@3e-synced.local')
                              ? u.email
                              : '';
                          const srcTag =
                            u.source === 'entra_mirror'
                              ? ' [Entra ID]'
                              : u.source === 'elite3e' || (u.email && !displayEmail)
                                ? ' [Elite 3E]'
                                : '';
                          return (
                            <option key={u.id} value={u.id}>
                              {u.name}{displayEmail ? ` (${displayEmail})` : ''}{srcTag}
                            </option>
                          );
                        })}
                      </select>
                      <select
                        value={addMemberRole}
                        onChange={(e) => setAddMemberRole(e.target.value as GroupMemberRole)}
                        className="sm:col-span-2 px-2.5 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      >
                        <option value="member">Member</option>
                        <option value="owner">Owner</option>
                      </select>
                      <input
                        type="text"
                        value={addMemberReason}
                        onChange={(e) => setAddMemberReason(e.target.value)}
                        required={selectedGroup.restrictedAccess}
                        placeholder={selectedGroup.restrictedAccess ? 'Audit reason (min 6 chars)*' : 'Reason (optional)'}
                        className="sm:col-span-3 px-2.5 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="submit"
                        disabled={busy || !addMemberUserId}
                        className="sm:col-span-2 px-3 py-2 text-xs font-medium text-white bg-[#1E3A5F] rounded-md hover:bg-[#162b47] disabled:opacity-50"
                      >
                        Add
                      </button>
                    </div>
                  </form>
                )}

                {/* Member Roster */}
                <div className="p-5 space-y-3">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                    Members ({selectedGroupMembers.length})
                  </div>
                  {selectedGroupMembers.length === 0 ? (
                    <div className="text-xs text-slate-400 py-4 text-center">No members assigned yet.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                      {selectedGroupMembers.map((m) => {
                        const u = userMap.get(m.userId);
                        return (
                          <div key={m.id} className="p-3 flex items-center justify-between gap-3 bg-white dark:bg-slate-900 text-xs">
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-2">
                                <span className="truncate">{u?.name ?? m.userId}</span>
                                <span className="px-1.5 py-0.5 rounded border text-[10px] font-mono bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                                  {m.memberRole}
                                </span>
                                {u && !u.active && (
                                  <span className="text-[10px] text-rose-600 dark:text-rose-400">Deactivated</span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {u?.email ?? '-'} · Added {formatGstDateTime(m.createdAt)} by {m.addedBy}
                              </div>
                            </div>
                            {canManage && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleRemoveMember(selectedGroup.id, m.userId)}
                                className="px-2.5 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-700 hover:border-red-300 dark:hover:text-red-400 flex items-center gap-1 shrink-0"
                              >
                                <UserMinus className="w-3 h-3" />
                                <span>Remove</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Saved Elite 3E Practices table */}
        {(savedPractices.length > 0 || groupTypeFilter === 'practice') && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Saved Elite 3E Practices Table
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Persisted in{' '}
                    <span className="font-mono text-[10px]">
                      {practicesMeta?.dbTable ?? 'public.elite3e_practices'}
                    </span>
                    {practicesMeta?.lastSyncedAt
                      ? ` · Last ${practicesMeta.lastMode === 'delta' ? 'delta' : 'force'} sync ${formatGstDateTime(practicesMeta.lastSyncedAt)}`
                      : ''}
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                {savedPractices.length} record{savedPractices.length === 1 ? '' : 's'}
              </span>
            </div>
            {savedPractices.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                No Elite 3E practices saved yet. Click <span className="font-medium text-slate-600 dark:text-slate-300">Force Sync</span> above to pull and save all practices.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wide border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2 font-medium">Code</th>
                      <th className="px-4 py-2 font-medium">Practice Name</th>
                      <th className="px-4 py-2 font-medium">Source Set</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium text-right">Last Synced</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {savedPractices.map((p) => (
                      <tr key={p.practiceCode} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {p.practiceCode}
                        </td>
                        <td className="px-4 py-2 font-medium text-slate-900 dark:text-slate-100">
                          {p.practiceName}
                        </td>
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {p.sourceSet || '-'}
                        </td>
                        <td className="px-4 py-2 whitespace-nowrap">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                              p.isActive
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                                : 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                            }`}
                          >
                            {p.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="px-4 py-2 font-mono text-[10px] text-slate-500 dark:text-slate-400 text-right whitespace-nowrap">
                          {p.syncedAt ? formatGstDateTime(p.syncedAt) : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Saved Elite 3E Offices table */}
        {(savedOffices.length > 0 || groupTypeFilter === 'office') && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[#1E3A5F] dark:text-sky-400" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Saved Elite 3E Offices Table
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Persisted in{' '}
                    <span className="font-mono text-[10px]">
                      {officesMeta?.dbTable ?? 'public.elite3e_offices'}
                    </span>
                    {officesMeta?.lastSyncedAt
                      ? ` · Last ${officesMeta.lastMode === 'delta' ? 'delta' : 'force'} sync ${formatGstDateTime(officesMeta.lastSyncedAt)}`
                      : ''}
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                {savedOffices.length} record{savedOffices.length === 1 ? '' : 's'}
              </span>
            </div>
            {savedOffices.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                No Elite 3E offices saved yet. Click <span className="font-medium text-slate-600 dark:text-slate-300">Force Sync</span> above to pull and save all offices.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wide border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2 font-medium">Code</th>
                      <th className="px-4 py-2 font-medium">Office Name</th>
                      <th className="px-4 py-2 font-medium">Source Set</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium text-right">Last Synced</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {savedOffices.map((o) => (
                      <tr key={o.officeCode} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {o.officeCode}
                        </td>
                        <td className="px-4 py-2 font-medium text-slate-900 dark:text-slate-100">
                          {o.officeName}
                        </td>
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {o.sourceSet || '-'}
                        </td>
                        <td className="px-4 py-2 whitespace-nowrap">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                              o.isActive
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                                : 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                            }`}
                          >
                            {o.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="px-4 py-2 font-mono text-[10px] text-slate-500 dark:text-slate-400 text-right whitespace-nowrap">
                          {o.syncedAt ? formatGstDateTime(o.syncedAt) : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        </div>
      )}

      {/* PROVISION USER MODAL */}
      {showCreateUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Provision Firm User</h2>
              <button type="button" onClick={() => setShowCreateUser(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateUser(e)} className="p-5 space-y-3 text-xs max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Full Name *</span>
                  <input
                    required
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Corporate Email *</span>
                  <input
                    required
                    type="email"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="name@houranipartners.com"
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">RBAC Role *</span>
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as Role)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {(payload?.roleCatalog ?? []).map((r) => (
                      <option key={r.role} value={r.role}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Office</span>
                  <select
                    value={newUserOffice}
                    onChange={(e) => setNewUserOffice(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {offices.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Practice</span>
                  <input
                    value={newUserPractice}
                    onChange={(e) => setNewUserPractice(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Department</span>
                  <input
                    value={newUserDept}
                    onChange={(e) => setNewUserDept(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Reporting Manager</span>
                <select
                  value={newUserManagerId}
                  onChange={(e) => setNewUserManagerId(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">None</option>
                  {(payload?.users ?? []).filter((u) => u.active).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} - {u.roleLabel}
                    </option>
                  ))}
                </select>
              </label>
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Additional Roles (Multi-Role Assignment)
                  </span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {normalizeUserRoles(newUserRole, newUserExtraRoles).length} assigned
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-md p-2.5 bg-slate-50 dark:bg-slate-950">
                  {(payload?.roleCatalog ?? []).map((r) => {
                    const isPrimary = r.role === newUserRole;
                    const checked = isPrimary || newUserExtraRoles.includes(r.role);
                    return (
                      <label
                        key={r.role}
                        className={`flex items-start gap-2 rounded px-1.5 py-1 ${isPrimary ? 'opacity-80 cursor-default' : 'cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900'}`}
                      >
                        <input
                          type="checkbox"
                          disabled={isPrimary}
                          checked={checked}
                          onChange={() =>
                            setNewUserExtraRoles((prev) =>
                              prev.includes(r.role) ? prev.filter((item) => item !== r.role) : [...prev, r.role]
                            )
                          }
                          className="mt-0.5"
                        />
                        <span className="min-w-0 leading-tight">
                          <span className="text-slate-800 dark:text-slate-200 block truncate">
                            {r.label}
                            {isPrimary && <span className="ml-1 text-[10px] text-sky-700 dark:text-sky-400">(Primary)</span>}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            {r.role}{r.privileged ? ' · Privileged' : ''}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  Allows small teams to combine roles while Segregation of Duties still prevents approving your own requests.
                </p>
              </div>
              <div className="space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Initial Security Groups</span>
                <div className="max-h-32 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-md p-2 space-y-1.5 bg-slate-50 dark:bg-slate-950">
                  {(payload?.groups ?? []).filter((g) => g.active).map((g) => {
                    const checked = newUserGroupIds.includes(g.id);
                    return (
                      <label key={g.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setNewUserGroupIds((prev) =>
                              checked ? prev.filter((id) => id !== g.id) : [...prev, g.id]
                            )
                          }
                        />
                        <span className="text-slate-800 dark:text-slate-200">{g.name}</span>
                        <span className="text-[10px] text-slate-400">({GROUP_TYPE_LABELS[g.groupType]})</span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Audit Reason (min 6 chars) *</span>
                <input
                  required
                  minLength={6}
                  value={newUserReason}
                  onChange={(e) => setNewUserReason(e.target.value)}
                  placeholder="e.g., New joiner onboarding approved by HR"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateUser(false)}
                  className="px-3.5 py-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-md bg-[#1E3A5F] text-white font-medium hover:bg-[#162b47] disabled:opacity-50"
                >
                  {busy ? 'Provisioning...' : 'Provision User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT USER MODAL */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Manage User Access</h2>
                <div className="text-[11px] font-mono text-slate-500">{editingUser.email}</div>
              </div>
              <button type="button" onClick={() => setEditingUser(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleUpdateUser(e)} className="p-5 space-y-3 text-xs max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Full Name *</span>
                  <input
                    required
                    value={editUserName}
                    onChange={(e) => setEditUserName(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">RBAC Role</span>
                  <select
                    value={editUserRole}
                    onChange={(e) => {
                      const next = e.target.value as Role;
                      setEditUserRole(next);
                      if (next === 'none') {
                        setEditUserExtraRoles([]);
                        setEditUserActive(false);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="none">None (Unassigned / Pending)</option>
                    {(payload?.roleCatalog ?? []).map((r) => (
                      <option key={r.role} value={r.role}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Office</span>
                  <select
                    value={editUserOffice}
                    onChange={(e) => setEditUserOffice(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {offices.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Practice</span>
                  <input
                    value={editUserPractice}
                    onChange={(e) => setEditUserPractice(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Department</span>
                  <input
                    value={editUserDept}
                    onChange={(e) => setEditUserDept(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Manager</span>
                  <select
                    value={editUserManagerId}
                    onChange={(e) => setEditUserManagerId(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">None</option>
                    {(payload?.users ?? [])
                      .filter((u) => u.id !== editingUser.id)
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Additional Roles (Multi-Role Assignment)
                  </span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {normalizeUserRoles(editUserRole, editUserExtraRoles).length} assigned
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-md p-2.5 bg-slate-50 dark:bg-slate-950">
                  {(payload?.roleCatalog ?? []).map((r) => {
                    const isPrimary = r.role === editUserRole;
                    const noPrimary = editUserRole === 'none';
                    const checked = isPrimary || (!noPrimary && editUserExtraRoles.includes(r.role));
                    return (
                      <label
                        key={r.role}
                        className={`flex items-start gap-2 rounded px-1.5 py-1 ${isPrimary || noPrimary ? 'opacity-60 cursor-default' : 'cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900'}`}
                      >
                        <input
                          type="checkbox"
                          disabled={isPrimary || noPrimary}
                          checked={checked}
                          onChange={() =>
                            setEditUserExtraRoles((prev) =>
                              prev.includes(r.role) ? prev.filter((item) => item !== r.role) : [...prev, r.role]
                            )
                          }
                          className="mt-0.5"
                        />
                        <span className="min-w-0 leading-tight">
                          <span className="text-slate-800 dark:text-slate-200 block truncate">
                            {r.label}
                            {isPrimary && <span className="ml-1 text-[10px] text-sky-700 dark:text-sky-400">(Primary)</span>}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            {r.role}{r.privileged ? ' · Privileged' : ''}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  Allows small teams to combine roles while Segregation of Duties still prevents approving your own requests.
                </p>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className={`flex items-center gap-2 ${editUserRole === 'none' ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    disabled={editUserRole === 'none'}
                    checked={editUserActive && editUserRole !== 'none'}
                    onChange={(e) => setEditUserActive(e.target.checked)}
                  />
                  <span>
                    {editUserRole === 'none'
                      ? 'Account Active (assign an RBAC role first to activate)'
                      : 'Account Active (uncheck to suspend sign-in)'}
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={editUserMfa} onChange={(e) => setEditUserMfa(e.target.checked)} />
                  <span>MFA Verified</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-amber-800 dark:text-amber-300">
                  <input type="checkbox" checked={editUserResetSso} onChange={(e) => setEditUserResetSso(e.target.checked)} />
                  <span>Reset Microsoft 365 Entra binding (re-binds on next SSO login)</span>
                </label>
              </div>

              {(() => {
                const editRolesChanged =
                  editUserRole !== editingUser.role ||
                  !areRoleListsEqual(
                    getUserRoles(editingUser),
                    normalizeUserRoles(editUserRole, editUserExtraRoles)
                  );
                const needsReason =
                  editRolesChanged || editUserActive !== editingUser.active || editUserResetSso;
                return (
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Audit Reason{' '}
                      {needsReason && <span className="text-rose-600">(required, min 6 chars)*</span>}
                    </span>
                    <input
                      value={editUserReason}
                      onChange={(e) => setEditUserReason(e.target.value)}
                      required={needsReason}
                      minLength={needsReason ? 6 : undefined}
                      placeholder="Describe approval reference or business justification"
                      className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </label>
                );
              })()}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-3.5 py-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-md bg-[#1E3A5F] text-white font-medium hover:bg-[#162b47] disabled:opacity-50"
                >
                  {busy ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE / EDIT GROUP MODAL */}
      {showCreateGroup && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {editingGroup ? 'Edit Security Group' : 'Create Security Group'}
              </h2>
              <button type="button" onClick={() => setShowCreateGroup(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveGroup(e)} className="p-5 space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Group Name *</span>
                <input
                  required
                  minLength={3}
                  disabled={Boolean(editingGroup?.isSystem)}
                  value={grpName}
                  onChange={(e) => setGrpName(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Description</span>
                <textarea
                  rows={2}
                  value={grpDesc}
                  onChange={(e) => setGrpDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Group Type</span>
                  <select
                    disabled={Boolean(editingGroup)}
                    value={grpType}
                    onChange={(e) => setGrpType(e.target.value as SecurityGroupType)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                  >
                    {(Object.keys(GROUP_TYPE_LABELS) as SecurityGroupType[]).map((t) => (
                      <option key={t} value={t}>
                        {GROUP_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Default RBAC Role</span>
                  <select
                    value={grpDefaultRole}
                    onChange={(e) => setGrpDefaultRole(e.target.value)}
                    className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">None (access group only)</option>
                    {(payload?.roleCatalog ?? []).map((r) => (
                      <option key={r.role} value={r.role}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Entra Group Object ID (optional GUID)</span>
                <input
                  value={grpEntraId}
                  onChange={(e) => setGrpEntraId(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  className="w-full px-3 py-2 font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={grpMfaRequired} onChange={(e) => setGrpMfaRequired(e.target.checked)} />
                  <span>Require MFA for members</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={grpRestricted} onChange={(e) => setGrpRestricted(e.target.checked)} />
                  <span>Restricted Access (require audit reason on member additions)</span>
                </label>
                {editingGroup && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={grpActive} onChange={(e) => setGrpActive(e.target.checked)} />
                    <span>Group Active</span>
                  </label>
                )}
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Audit Note</span>
                <input
                  value={grpReason}
                  onChange={(e) => setGrpReason(e.target.value)}
                  placeholder="Optional reason for audit log"
                  className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateGroup(false)}
                  className="px-3.5 py-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-md bg-[#1E3A5F] text-white font-medium hover:bg-[#162b47] disabled:opacity-50"
                >
                  {busy ? 'Saving...' : editingGroup ? 'Save Group' : 'Create Group'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
