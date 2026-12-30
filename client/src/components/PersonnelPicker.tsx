import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, UsersRound } from 'lucide-react';
import type { AuthUser, PersonnelGroup } from '@cadre/shared';
import { errorMessage, request } from '../api';
import { Button, Input } from './ui';

export interface CadreUser extends AuthUser { isActive: boolean; departmentActive?: boolean; directoryManaged?: boolean }
export function usePersonnelOptions(reloadToken = 0, includeDirectory = false) {
  const [users, setUsers] = useState<CadreUser[]>([]);
  const [groups, setGroups] = useState<PersonnelGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let active = true; setLoading(true); setError('');
    Promise.all([request<{ items: CadreUser[] }>('/api/admin/users'), request<{ items: PersonnelGroup[] }>('/api/admin/personnel-groups')])
      .then(([people, personnel]) => { if (active) { setUsers(people.items.filter((user) => user.role === 'evaluator' || (includeDirectory && user.role === 'visitor'))); setGroups(personnel.items); } })
      .catch((err) => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadToken, version, includeDirectory]);
  return { users, groups, loading, error, refresh };
}

interface Props {
  users: CadreUser[];
  groups?: PersonnelGroup[];
  selected: number[];
  groupIds?: number[];
  onChange: (ids: number[]) => void;
  onGroupsChange?: (ids: number[]) => void;
  preserveUnavailable?: boolean;
}

export default function PersonnelPicker({ users, groups = [], selected, groupIds = [], onChange, onGroupsChange, preserveUnavailable = false }: Props) {
  const [search, setSearch] = useState('');
  const selectedIds = new Set(selected);
  const available = useMemo(() => new Set(users.filter((user) => user.isActive && user.departmentActive !== false).map((user) => user.id)), [users]);
  const filtered = users.filter((user) => `${user.name}${user.phone}${user.departmentPath ?? ''}${user.wecomUserId ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  function selectGroup(group: PersonnelGroup) {
    const adding = !groupIds.includes(group.id);
    const nextGroups = adding ? [...groupIds, group.id] : groupIds.filter((id) => id !== group.id);
    if (adding) onChange([...new Set([...selected, ...group.memberIds.filter((id) => available.has(id))])]);
    else {
      const retained = new Set(groups.filter((item) => nextGroups.includes(item.id)).flatMap((item) => item.memberIds));
      onChange(selected.filter((id) => !group.memberIds.includes(id) || retained.has(id)));
    }
    onGroupsChange?.(nextGroups);
  }
  return <section className="personnel-picker" aria-label="选择参与人员">
    {onGroupsChange && <><div className="picker-title"><UsersRound size={18} /><strong>按人员组选择</strong><span>可多选，再调整具体成员</span></div>
      <div className="picker-groups">{groups.filter((group) => group.isActive).map((group) => <label key={group.id} className={groupIds.includes(group.id) ? 'picker-group selected' : 'picker-group'}>
        <input type="checkbox" data-testid={`personnel-group-${group.id}`} checked={groupIds.includes(group.id)} onChange={() => selectGroup(group)} />
        <span>{group.name}<small>{group.memberIds.filter((id) => available.has(id)).length} 人可选</small></span>
      </label>)}{!groups.some((group) => group.isActive) && <p className="form-note">暂无启用的人员组，可直接选择成员，或到人员管理创建人员组。</p>}</div></>}
    {onGroupsChange && selected.some((id) => !available.has(id)) && <div className="picker-warning"><span>{preserveUnavailable ? '原名单中已停用的人员可保留，也可手动移除；新增人员须处于启用状态。' : '名单中有已停用或不再可选的人员，请在开启周期前移除。'}</span><Button type="button" size="sm" variant="ghost" onClick={() => onChange(selected.filter((id) => available.has(id)))}>移除失效成员</Button></div>}
    <div className="picker-toolbar"><div className="search-box"><Search size={16} /><Input aria-label="搜索参与人员" placeholder="搜索姓名、手机号或部门" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...new Set([...selected, ...filtered.filter((user) => user.isActive && user.departmentActive !== false).map((user) => user.id)])])}>全选筛选结果</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => { onChange([]); onGroupsChange?.([]); }}>清空</Button><strong className="picker-count">已选 {selected.length} 人</strong></div>
    <div className="picker-members">{filtered.map((user) => <label className={`picker-member${selectedIds.has(user.id) ? ' selected' : ''}`} key={user.id}>
      <input type="checkbox" data-testid={`participant-${user.id}`} aria-label={`选择${user.name}`} checked={selectedIds.has(user.id)} disabled={(!user.isActive || user.departmentActive === false) && !selectedIds.has(user.id)}
        onChange={(event) => onChange(event.target.checked ? [...selected, user.id] : selected.filter((id) => id !== user.id))} />
      <span><strong>{user.name}{!user.isActive && <small className="number-amber"> · 已停用</small>}{user.departmentActive === false && <small className="number-amber"> · 部门停用</small>}</strong><small>{user.departmentPath || '未设置部门'}</small></span><small>{user.phone}</small>
    </label>)}{filtered.length === 0 && <p className="picker-empty">没有符合条件的人员</p>}</div>
  </section>;
}
