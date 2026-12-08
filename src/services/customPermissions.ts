import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  orderBy,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import { CustomPermission, UserRole } from '../types';
import { getTodayIsoDate } from '../utils/formatters';
import { buildAuditLogDocument } from './audit';
import { getCurrentActor } from './firestore';
import { assertAuthorized } from './rbac';

const CUSTOM_PERMISSIONS_COLLECTION = 'custom_permissions';

function enforceManagePermissions(): void {
  const check = assertAuthorized(getCurrentActor(), 'settings:manage');
  if (!check.ok) {
    throw new Error(check.error);
  }
}

export const customPermissionsService = {
  async list(): Promise<CustomPermission[]> {
    const permsRef = collection(db, CUSTOM_PERMISSIONS_COLLECTION);
    const q = query(permsRef, orderBy('createdAt', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    })) as CustomPermission[];
  },

  async create(data: Omit<CustomPermission, 'id' | 'createdAt'>): Promise<CustomPermission> {
    enforceManagePermissions();
    // Qitta Manager strictly has a single menu item ('qittat')
    const sanitizedRoles = (data.availableForRoles ?? []).filter((r) => r !== 'مسؤول القطات');
    const id = crypto.randomUUID();
    const permission: CustomPermission = {
      ...data,
      availableForRoles: sanitizedRoles.length > 0 ? sanitizedRoles : ['مدير الصندوق'],
      id,
      createdAt: new Date().toISOString(),
    };
    const batch = writeBatch(db);
    batch.set(doc(db, CUSTOM_PERMISSIONS_COLLECTION, id), {
      ...permission,
      created_at: serverTimestamp(),
    });
    const authUid = auth.currentUser?.uid;
    const actor = getCurrentActor();
    if (authUid) {
      const auditPayload = buildAuditLogDocument(
        {
          action: 'custom_permission_created',
          section: 'settings',
          performedByUid: authUid,
          performedByName: actor?.name || 'مدير الصندوق',
          performedByRole: actor?.role || 'مدير الصندوق',
          targetEntityType: 'custom_permissions',
          targetEntityId: id,
          description: `إنشاء صلاحية مخصصة: ${permission.name} (${permission.key})`,
          newValues: {
            key: permission.key,
            name: permission.name,
            availableForRoles: permission.availableForRoles,
          },
          businessDate: getTodayIsoDate(),
          status: 'success',
          details: { key: permission.key, name: permission.name },
        },
        { uid: authUid, name: actor?.name, role: actor?.role }
      );
      batch.set(doc(db, 'audit_logs', crypto.randomUUID()), {
        ...auditPayload,
        timestamp: serverTimestamp(),
      });
    }
    await batch.commit();
    return permission;
  },

  async update(id: string, data: Partial<CustomPermission>): Promise<void> {
    enforceManagePermissions();
    const ref = doc(db, CUSTOM_PERMISSIONS_COLLECTION, id);
    const prevSnap = await getDoc(ref);
    const prevData = prevSnap.exists() ? prevSnap.data() : null;
    const cleanData: Partial<CustomPermission> = { ...data };
    if (cleanData.availableForRoles) {
      const sanitizedRoles = cleanData.availableForRoles.filter((r) => r !== 'مسؤول القطات');
      cleanData.availableForRoles = sanitizedRoles.length > 0 ? sanitizedRoles : ['مدير الصندوق'];
    }
    const batch = writeBatch(db);
    batch.set(ref, cleanData, { merge: true });
    const authUid = auth.currentUser?.uid;
    const actor = getCurrentActor();
    if (authUid) {
      const auditPayload = buildAuditLogDocument(
        {
          action: 'custom_permission_updated',
          section: 'settings',
          performedByUid: authUid,
          performedByName: actor?.name || 'مدير الصندوق',
          performedByRole: actor?.role || 'مدير الصندوق',
          targetEntityType: 'custom_permissions',
          targetEntityId: id,
          description: `تعديل صلاحية مخصصة: ${cleanData.name ?? prevData?.name ?? id}`,
          previousValues: prevData
            ? {
                key: prevData.key,
                name: prevData.name,
                description: prevData.description,
                availableForRoles: prevData.availableForRoles,
              }
            : null,
          newValues: {
            key: cleanData.key ?? prevData?.key,
            name: cleanData.name ?? prevData?.name,
            description: cleanData.description ?? prevData?.description,
            availableForRoles: cleanData.availableForRoles ?? prevData?.availableForRoles,
          },
          businessDate: getTodayIsoDate(),
          status: 'success',
          details: { id },
        },
        { uid: authUid, name: actor?.name, role: actor?.role }
      );
      batch.set(doc(db, 'audit_logs', crypto.randomUUID()), {
        ...auditPayload,
        timestamp: serverTimestamp(),
      });
    }
    await batch.commit();
  },

  async delete(id: string): Promise<void> {
    enforceManagePermissions();
    const ref = doc(db, CUSTOM_PERMISSIONS_COLLECTION, id);
    const prevSnap = await getDoc(ref);
    const prevData = prevSnap.exists() ? prevSnap.data() : null;
    const batch = writeBatch(db);
    batch.delete(ref);
    const authUid = auth.currentUser?.uid;
    const actor = getCurrentActor();
    if (authUid) {
      const auditPayload = buildAuditLogDocument(
        {
          action: 'custom_permission_deleted',
          section: 'settings',
          performedByUid: authUid,
          performedByName: actor?.name || 'مدير الصندوق',
          performedByRole: actor?.role || 'مدير الصندوق',
          targetEntityType: 'custom_permissions',
          targetEntityId: id,
          description: `حذف صلاحية مخصصة: ${prevData?.name ?? id}`,
          previousValues: prevData
            ? {
                key: prevData.key,
                name: prevData.name,
                availableForRoles: prevData.availableForRoles,
              }
            : null,
          businessDate: getTodayIsoDate(),
          status: 'success',
          details: { id, key: prevData?.key ?? null },
        },
        { uid: authUid, name: actor?.name, role: actor?.role }
      );
      batch.set(doc(db, 'audit_logs', crypto.randomUUID()), {
        ...auditPayload,
        timestamp: serverTimestamp(),
      });
    }
    await batch.commit();
  },

  // Get all permissions (built-in + custom) for a specific role
  async getPermissionsForRole(role: UserRole): Promise<{ builtIn: string[]; custom: CustomPermission[] }> {
    const builtInPermissions = await this.getBuiltInPermissionsForRole(role);
    const customPerms = await this.list();
    const roleCustomPerms = customPerms.filter(p => p.availableForRoles.includes(role) && !p.isSystem);
    
    return {
      builtIn: builtInPermissions,
      custom: roleCustomPerms,
    };
  },

  async getBuiltInPermissionsForRole(role: UserRole): Promise<string[]> {
    const { ROLE_DEFAULT_PERMISSIONS } = await import('./rbac');
    return ROLE_DEFAULT_PERMISSIONS[role] || [];
  },

  // Validate if a user has a specific permission (built-in or custom)
  async userHasPermission(userPermissions: string[], customPermissions: CustomPermission[], permissionKey: string): Promise<boolean> {
    // Check built-in permissions
    if (userPermissions.includes(permissionKey)) return true;
    
    // Check custom permissions
    const customPerm = customPermissions.find(p => p.key === permissionKey);
    return !!customPerm;
  },
};

// Default system permissions that cannot be deleted
export const SYSTEM_PERMISSIONS: Omit<CustomPermission, 'id' | 'createdAt'>[] = [
  {
    key: 'dashboard' as any,
    name: 'لوحة التحكم',
    description: 'عرض لوحة التحكم الرئيسية والإحصائيات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق', 'رئيس المجموعة'],
  },
  {
    key: 'members' as any,
    name: 'إدارة الأعضاء',
    description: 'إضافة، تعديل، أرشفة، استيراد الأعضاء',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'groups' as any,
    name: 'إدارة المجموعات',
    description: 'إنشاء، تعديل، نقل أعضاء بين المجموعات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'subscriptions' as any,
    name: 'الاشتراكات والرسوم',
    description: 'إدارة السنوات المالية، الرسوم، إنشاء المستحقات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'payments' as any,
    name: 'سجل السداد',
    description: 'تسجيل وتعديل المدفوعات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'overdue' as any,
    name: 'المتأخرات',
    description: 'متابعة المستحقات المتأخرة',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق', 'رئيس المجموعة'],
  },
  {
    key: 'qittat' as any,
    name: 'القطات',
    description: 'إدارة القطات والمساهمات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق', 'مسؤول القطات'],
  },
  {
    key: 'marriage-aid' as any,
    name: 'معونة الزواج',
    description: 'تسجيل واعتماد معونات الزواج',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'expenses' as any,
    name: 'مصروفات الصندوق',
    description: 'تسجيل، تعديل، عكس المصروفات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'reports' as any,
    name: 'التقارير والكشوفات',
    description: 'عرض وتصدير التقارير المالية',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق', 'رئيس المجموعة'],
  },
  {
    key: 'users' as any,
    name: 'المستخدمون والصلاحيات',
    description: 'إدارة حسابات المستخدمين والصلاحيات',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'settings' as any,
    name: 'إعدادات النظام',
    description: 'تعديل إعدادات الصندوق، النسخ الاحتياطي',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'audit-logs' as any,
    name: 'سجل التدقيق',
    description: 'عرض سجل العمليات الحساسة',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
  {
    key: 'cash-transactions' as any,
    name: 'دفتر الحركات النقدية',
    description: 'عرض السجل الموحد للأموال الداخلة والخارجة',
    createdBy: 'system',
    isSystem: true,
    availableForRoles: ['مدير الصندوق'],
  },
];