import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  Plus,
  Search,
  Filter,
  Edit,
  Trash2,
  User,
  Phone,
  Mail,
  MapPin,
  Package,
  DollarSign,
  Calendar,
  SortAsc,
  SortDesc,
  Printer,
  Eye,
  RefreshCw,
  CheckCircle,
} from "lucide-react";
import {
  collection,
  getDocs,
  writeBatch,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where,
  orderBy,
  DocumentData,
  QuerySnapshot,
} from "firebase/firestore";
import { db } from "../config/firebase";
import { fetchCacheFirst } from "../utils/cacheFirst";
import { subscribeAll } from "../utils/live";
import { matchesSearch } from "../utils/search";
import {
  Currency,
  DEFAULT_CURRENCY,
  formatMoney,
  formatTotalsByCurrency,
  normalizeCurrency,
  sumByCurrency,
} from "../utils/currency";
import { Pagination } from "../components/Pagination";
import {
  FiltersBar,
  SearchField,
  SelectField,
  SortControl,
} from "../components/Filters";
import {
  ACCOUNT_LABEL,
  accountKeyOf,
  accountOptions,
} from "../utils/supplierAccounts";

import { useNavigate } from "react-router-dom";
import "./Suppliers.css";
import { useSubmitGuard } from "../utils/submitGuard";

interface Supplier {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  totalElements: number;
  /** The SHEKEL part — what the sort compares. */
  totalValue: number;
  /** The full value: one figure per currency the supplier's lines use. */
  valuesByCurrency: Array<{ currency: Currency; total: number }>;
  lastOrderDate?: string;
  createdAt: string;
  updatedAt?: string;
}

interface SupplierElement {
  id: string;
  supplierId: string;
  supplierName: string;
  orderId: string;
  orderTitle: string;
  customerId: string;
  customerName: string;
  elementName: string;
  elementType: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  totalPrice: number;
  currency?: Currency;
  orderDate: string;
  notes?: string;
}

/**
 * A supplier's figures, totalled over whichever items are handed in.
 * The whole item list gives the supplier's own totals; one account's
 * items give what that account drew from them.
 */
function withStats(
  supplier: Supplier,
  elements: SupplierElement[]
): Supplier {
  const own = elements.filter((element) => element.supplierId === supplier.id);

  // Lines carry their own currency and nothing is converted, so a
  // supplier's value is a split. `totalValue` keeps the shekel part,
  // which is what the column sort compares.
  const valuesByCurrency = sumByCurrency(
    own.map((element) => ({
      amount: element.totalPrice || 0,
      currency: element.currency,
    }))
  );

  return {
    ...supplier,
    totalElements: own.length,
    totalValue:
      valuesByCurrency.find((v) => v.currency === DEFAULT_CURRENCY)?.total || 0,
    valuesByCurrency,
    lastOrderDate:
      own.length > 0
        ? [...own].sort(
            (a, b) =>
              new Date(b.orderDate).getTime() - new Date(a.orderDate).getTime()
          )[0].orderDate
        : undefined,
  };
}

export function Suppliers() {
  const [submitting, runGuarded] = useSubmitGuard();
  const navigate = useNavigate();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [filteredSuppliers, setFilteredSuppliers] = useState<Supplier[]>([]);
  const [paginatedSuppliers, setPaginatedSuppliers] = useState<Supplier[]>([]);
  const [supplierElements, setSupplierElements] = useState<SupplierElement[]>(
    []
  );
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [sortBy, setSortBy] = useState({
    field: "name",
    order: "asc" as "asc" | "desc",
  });
  // One supplier commonly delivers to several accounts at once. This
  // narrows every figure on the page to a single one of them.
  const [accountFilter, setAccountFilter] = useState("all");
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supplierForm, setSupplierForm] = useState({
    name: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
  });

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [totalPages, setTotalPages] = useState(0);

  // Add-modal: focus the first field on open, and keep the dialog open
  // after a successful add so several suppliers can be entered in a row.
  const addModalRef = useRef<HTMLDivElement | null>(null);
  const [addSuccess, setAddSuccess] = useState(false);

  const focusFirstField = () => {
    setTimeout(() => {
      addModalRef.current
        ?.querySelector<HTMLElement>(
          "input:not([type=hidden]):not([disabled]), select, textarea"
        )
        ?.focus();
    }, 60);
  };

  useEffect(() => {
    if (showAddModal) {
      setAddSuccess(false);
      focusFirstField();
    }
  }, [showAddModal]);

  // Cascade-delete flow: typed "موافق" confirmation required
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [supplierToDelete, setSupplierToDelete] = useState<Supplier | null>(
    null
  );
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);

  const closeDeleteModal = () => {
    if (deleting) return;
    setShowDeleteModal(false);
    setSupplierToDelete(null);
    setDeleteConfirmText("");
  };

  useEffect(() => {
    setLoading(true);
    // Live subscription: instant paint from the persistent cache, then
    // the server, then every later change (own writes appear at once).
    const unsubscribe = subscribeAll(
      [
        query(collection(db, "suppliers"), orderBy("createdAt", "desc")),
        collection(db, "orderItems"),
        collection(db, "orders"),
        collection(db, "customers"),
      ],
      applySnapshots,
      () => setLoading(false),
      (error) => console.error("Error fetching data:", error)
    );
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyFiltersAndSort();
  }, [
    suppliers,
    supplierElements,
    searchTerm,
    accountFilter,
    sortBy,
    currentPage,
    itemsPerPage,
  ]);

  // Any change to the search, the filter or the sort restarts from page 1
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, accountFilter, sortBy]);

  // Runs once from the local cache (instant paint) and again with the
  // server result. Must fully replace state, never append.
  const applySnapshots = (snapshots: Array<QuerySnapshot<DocumentData>>) => {
    const [
      suppliersSnapshot,
      orderItemsSnapshot,
      ordersSnapshot,
      customersSnapshot,
    ] = snapshots;

    // Fetch suppliers
    const suppliersData: Supplier[] = [];
    suppliersSnapshot.forEach((doc) => {
      suppliersData.push({ id: doc.id, ...doc.data() } as Supplier);
    });

    // Fetch supplier elements from orderItems collection
    const elementsData: SupplierElement[] = [];

    // Also fetch orders to get order titles and customer IDs
    const ordersMap: { [key: string]: any } = {};
    ordersSnapshot.forEach((orderDoc) => {
      ordersMap[orderDoc.id] = orderDoc.data();
    });

    // Also fetch customers to get customer names
    const customersMap: { [key: string]: any } = {};
    customersSnapshot.forEach((customerDoc) => {
      customersMap[customerDoc.id] = customerDoc.data();
    });

    orderItemsSnapshot.forEach((itemDoc) => {
      const itemData = itemDoc.data();
      if (itemData.supplierId && itemData.supplierName) {
        const orderId = itemData.orderId;
        const orderData = ordersMap[orderId];
        const customerId = orderData?.customerId;
        const customerData = customersMap[customerId];

        elementsData.push({
          id: itemDoc.id,
          supplierId: itemData.supplierId,
          supplierName: itemData.supplierName,
          orderId: orderId,
          orderTitle: orderData?.title || "طلب بدون عنوان",
          customerId: customerId || "",
          customerName: customerData?.name || "عميل غير معروف",
          elementName: itemData.name,
          elementType: itemData.type,
          quantity: itemData.quantity,
          unit: itemData.unit,
          unitPrice: itemData.unitPrice,
          totalPrice: itemData.total,
          currency: normalizeCurrency(itemData.currency),
          orderDate: orderData?.date || itemData.createdAt,
          notes: itemData.notes,
        });
      }
    });

    setSupplierElements(elementsData);

    // Calculate supplier statistics
    const suppliersWithStats = suppliersData.map((supplier) =>
      withStats(supplier, elementsData)
    );

    setSuppliers(suppliersWithStats);
  };

  /** Built from every item, so narrowing never empties the list you
   *  narrowed with. */
  const accounts = useMemo(
    () => accountOptions(supplierElements),
    [supplierElements]
  );

  const selectedAccountName =
    accountFilter === "all"
      ? ""
      : accounts.find((o) => o.value === accountFilter)?.label || "";

  const applyFiltersAndSort = () => {
    // Narrowing to one account re-totals every supplier over that
    // account's items alone, and drops the suppliers it never used — so
    // the cards and the summary read as "what this project drew", not
    // as the supplier's whole history.
    let filtered =
      accountFilter === "all"
        ? [...suppliers]
        : suppliers
            .map((supplier) =>
              withStats(
                supplier,
                supplierElements.filter(
                  (element) => accountKeyOf(element) === accountFilter
                )
              )
            )
            .filter((supplier) => supplier.totalElements > 0);

    // Apply search
    if (searchTerm) {
      filtered = filtered.filter((supplier) =>
        matchesSearch(supplier, searchTerm)
      );
    }

    // Apply sorting
    const contactOf = (s: Supplier) =>
      [s.phone, s.email, s.address].filter(Boolean).join(" ");

    filtered.sort((a, b) => {
      let aValue: any;
      let bValue: any;

      if (sortBy.field === "contact") {
        // "معلومات الاتصال" is a composed column — sort on the same text
        aValue = contactOf(a);
        bValue = contactOf(b);
      } else {
        aValue = a[sortBy.field as keyof Supplier];
        bValue = b[sortBy.field as keyof Supplier];
      }

      if (sortBy.field === "lastOrderDate") {
        aValue = aValue ? new Date(aValue).getTime() : 0;
        bValue = bValue ? new Date(bValue).getTime() : 0;
      } else if (
        sortBy.field === "totalElements" ||
        sortBy.field === "totalValue"
      ) {
        aValue = Number(aValue) || 0;
        bValue = Number(bValue) || 0;
      } else {
        aValue = (aValue ?? "").toString();
        bValue = (bValue ?? "").toString();
      }

      if (sortBy.order === "asc") {
        return aValue > bValue ? 1 : -1;
      } else {
        return aValue < bValue ? 1 : -1;
      }
    });

    setFilteredSuppliers(filtered);

    // Calculate pagination
    const totalPages = Math.ceil(filtered.length / itemsPerPage);
    setTotalPages(totalPages);

    // Reset to first page if current page is beyond total pages
    if (currentPage > totalPages && totalPages > 0) {
      setCurrentPage(1);
    }

    // Get paginated data
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    const paginated = filtered.slice(startIndex, endIndex);
    setPaginatedSuppliers(paginated);
  };

  const handleAddSupplier = async () => {
    try {
      const newSupplier = {
        ...supplierForm,
        totalElements: 0,
        totalValue: 0,
        valuesByCurrency: [],
        createdAt: new Date().toISOString(),
      };

      await addDoc(collection(db, "suppliers"), newSupplier);
      // The live subscription picks up the change automatically.

      // Stay open for the next entry: reset the form, confirm inline,
      // and put the cursor back in the first field.
      setSupplierForm({
        name: "",
        phone: "",
        email: "",
        address: "",
        notes: "",
      });
      setAddSuccess(true);
      focusFirstField();
      setTimeout(() => setAddSuccess(false), 2500);
    } catch (error) {
      console.error("Error adding supplier:", error);
    }
  };

  const handleEditSupplier = (supplier: Supplier) => {
    setEditingSupplier(supplier);
    setSupplierForm({
      name: supplier.name,
      phone: supplier.phone || "",
      email: supplier.email || "",
      address: supplier.address || "",
      notes: supplier.notes || "",
    });
    setShowEditModal(true);
  };

  const handleUpdateSupplier = async () => {
    if (!editingSupplier) return;

    try {
      const updatedSupplier = {
        ...supplierForm,
        updatedAt: new Date().toISOString(),
      };

      await updateDoc(
        doc(db, "suppliers", editingSupplier.id),
        updatedSupplier
      );

      // The live subscription picks up the change automatically.

      alert("تم تحديث المورد بنجاح!");
      setShowEditModal(false);
      setEditingSupplier(null);
      setSupplierForm({
        name: "",
        phone: "",
        email: "",
        address: "",
        notes: "",
      });
    } catch (error) {
      console.error("Error updating supplier:", error);
    }
  };

  const handleDeleteSupplier = (supplier: Supplier) => {
    setSupplierToDelete(supplier);
    setDeleteConfirmText("");
    setShowDeleteModal(true);
  };

  // Cascade delete: removes the supplier AND all their payments, and
  // UNLINKS the supplier from order elements (customers' order data —
  // items, totals, balances — must stay intact). The supplier doc goes
  // in the LAST batch so a mid-failure stays safely retryable.
  const confirmDeleteSupplier = async () => {
    if (!supplierToDelete || deleting) return;

    setDeleting(true);
    try {
      const supplierId = supplierToDelete.id;

      const [paymentsSnap, itemsSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, "supplierPayments"),
            where("supplierId", "==", supplierId)
          )
        ),
        getDocs(
          query(
            collection(db, "orderItems"),
            where("supplierId", "==", supplierId)
          )
        ),
      ]);

      const ops = [
        ...itemsSnap.docs.map((d) => ({ ref: d.ref, del: false })),
        ...paymentsSnap.docs.map((d) => ({ ref: d.ref, del: true })),
        { ref: doc(db, "suppliers", supplierId), del: true },
      ];

      // Firestore batches cap at 500 operations — commit in chunks
      for (let i = 0; i < ops.length; i += 450) {
        const batch = writeBatch(db);
        ops.slice(i, i + 450).forEach((op) => {
          if (op.del) {
            batch.delete(op.ref);
          } else {
            batch.update(op.ref, { supplierId: "", supplierName: "" });
          }
        });
        await batch.commit();
      }

      setShowDeleteModal(false);
      setSupplierToDelete(null);
      setDeleteConfirmText("");
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error deleting supplier:", error);
      alert("حدث خطأ أثناء حذف المورد وبياناته — لم يتم حذف المورد، حاول مجدداً");
    } finally {
      setDeleting(false);
    }
  };

  const handleViewSupplier = (supplier: Supplier) => {
    // Carry the account through, so the detail page opens already
    // narrowed to the one being looked at.
    navigate(
      accountFilter === "all"
        ? `/suppliers/${supplier.id}`
        : `/suppliers/${supplier.id}?customer=${encodeURIComponent(
            accountFilter
          )}`
    );
  };

  const handleSort = (field: string) => {
    setSortBy((prev) => ({
      field,
      order: prev.field === field && prev.order === "desc" ? "asc" : "desc",
    }));
  };

  const getSortIcon = (field: string) => {
    if (sortBy.field !== field) return null;
    return sortBy.order === "asc" ? (
      <SortAsc size={16} />
    ) : (
      <SortDesc size={16} />
    );
  };


  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-GB");
  };

  const printSuppliers = () => {
    try {
      const printWindow = window.open("", "_blank");
      if (printWindow) {
        printWindow.document.write(`
          <!DOCTYPE html>
          <html dir="rtl" lang="ar">
          <head>
            <meta charset="UTF-8">
            <title>قائمة الموردين</title>
            <style>
              body { font-family: Arial, sans-serif; margin: 20px; direction: rtl; }
              .header { text-align: center; margin-bottom: 30px; border-bottom: 2px solid #2b241c; padding-bottom: 20px; }
              table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
              th, td { border: 1px solid #d8cdbb; padding: 8px; text-align: right; }
              th { background-color: #f0eae0; font-weight: bold; }
              .summary { margin-top: 20px; padding: 15px; background-color: #faf6ee; border-radius: 8px; }
              @media print { body { margin: 0; } }
            </style>
          </head>
          <body>
            <div class="header">
              <h1>قائمة الموردين</h1>
              ${
                accountFilter === "all"
                  ? ""
                  : `<h2>المسحوب لحساب: ${selectedAccountName}</h2>`
              }
              <p>تم طباعة هذا التقرير في: ${new Date().toLocaleDateString("en-GB")}</p>
            </div>
            <table>
              <thead>
                <tr>
                  <th>اسم المورد</th>
                  <th>الهاتف</th>
                  <th>البريد الإلكتروني</th>
                  <th>عدد العناصر</th>
                  <th>إجمالي القيمة</th>
                  <th>آخر طلبية</th>
                </tr>
              </thead>
              <tbody>
                ${filteredSuppliers
                  .map(
                    (supplier) => `
                  <tr>
                    <td>${supplier.name}</td>
                    <td>${supplier.phone || "-"}</td>
                    <td>${supplier.email || "-"}</td>
                    <td>${supplier.totalElements || 0}</td>
                    <td>${formatTotalsByCurrency(
                      (supplier.valuesByCurrency || []).map((v) => ({
                        amount: v.total,
                        currency: v.currency,
                      }))
                    )}</td>
                    <td>${
                      supplier.lastOrderDate
                        ? formatDate(supplier.lastOrderDate)
                        : "-"
                    }</td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
            <div class="summary">
              <h3>ملخص</h3>
              <p><strong>إجمالي الموردين:</strong> ${
                filteredSuppliers.length
              }</p>
              <p><strong>إجمالي العناصر:</strong> ${filteredSuppliers.reduce(
                (sum, s) => sum + (s.totalElements || 0),
                0
              )}</p>
              <p><strong>إجمالي القيمة:</strong> ${formatTotalsByCurrency(
                filteredSuppliers.flatMap((s) =>
                  (s.valuesByCurrency || []).map((v) => ({
                    amount: v.total,
                    currency: v.currency,
                  }))
                )
              )}</p>
            </div>
          </body>
          </html>
        `);
        printWindow.document.close();
        printWindow.print();
      }
    } catch (error) {
      console.error("Error printing suppliers:", error);
      alert("حدث خطأ أثناء الطباعة");
    }
  };

  // Pagination functions
  const handlePageChange = (page: number) => {
    setCurrentPage(page);
  };

  const handleItemsPerPageChange = (newItemsPerPage: number) => {
    setItemsPerPage(newItemsPerPage);
    setCurrentPage(1); // Reset to first page when changing items per page
  };

  const getPageNumbers = () => {
    const pages = [];
    const maxVisiblePages = 5;
    let startPage = Math.max(1, currentPage - Math.floor(maxVisiblePages / 2));
    let endPage = Math.min(totalPages, startPage + maxVisiblePages - 1);

    if (endPage - startPage + 1 < maxVisiblePages) {
      startPage = Math.max(1, endPage - maxVisiblePages + 1);
    }

    for (let i = startPage; i <= endPage; i++) {
      pages.push(i);
    }
    return pages;
  };

  if (loading) {
    return (
      <div className="suppliers-container">
        <div className="loading-spinner">
          <div className="spinner"></div>
          <p>جاري تحميل الموردين...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="suppliers-container">
      {/* Header */}
      <div className="suppliers-header">
        <div className="suppliers-header-content">
          <h1>الموردين</h1>
          <p>إدارة جميع الموردين والعناصر الموردة</p>
        </div>
        <div className="suppliers-header-actions">
          <button
            className="suppliers-payments-btn"
            onClick={() => navigate("/supplier-payments")}
            title="إدارة دفعات الموردين"
          >
            <DollarSign className="suppliers-btn-icon" />
            دفعات الموردين
          </button>
          <button
            className="suppliers-print-btn"
            onClick={printSuppliers}
            title="طباعة قائمة الموردين"
          >
            <Printer className="suppliers-btn-icon" />
            طباعة
          </button>
          <button
            className="suppliers-add-supplier-btn"
            onClick={() => setShowAddModal(true)}
          >
            <Plus className="suppliers-btn-icon" />
            إضافة مورد جديد
          </button>
        </div>
      </div>

      {/* What the figures below are counting, whenever that is not
          everything. */}
      {accountFilter !== "all" && (
        <div className="suppliers-scope-note">
          <Filter size={14} aria-hidden="true" />
          <span>
            الأرقام أدناه تخص <strong>{selectedAccountName}</strong> فقط — ما
            سُحب من كل مورد لهذا الحساب.
          </span>
          <button
            type="button"
            className="suppliers-scope-clear"
            onClick={() => setAccountFilter("all")}
          >
            عرض الكل
          </button>
        </div>
      )}

      {/* Summary Section */}
      <div className="suppliers-summary-section">
        <div className="suppliers-summary-cards">
          <div className="suppliers-summary-card">
            <div className="suppliers-summary-icon">
              <User />
            </div>
            <div className="suppliers-summary-content">
              <h3>إجمالي الموردين</h3>
              <p className="suppliers-summary-number">
                {filteredSuppliers.length}
              </p>
            </div>
          </div>
          <div className="suppliers-summary-card">
            <div className="suppliers-summary-icon">
              <Package />
            </div>
            <div className="suppliers-summary-content">
              <h3>إجمالي العناصر</h3>
              <p className="suppliers-summary-number">
                {filteredSuppliers.reduce(
                  (sum, s) => sum + (s.totalElements || 0),
                  0
                )}
              </p>
            </div>
          </div>
          <div className="suppliers-summary-card">
            <div className="suppliers-summary-icon">
              <DollarSign />
            </div>
            <div className="suppliers-summary-content">
              <h3>إجمالي القيمة</h3>
              {sumByCurrency(
                filteredSuppliers.flatMap((s) =>
                  (s.valuesByCurrency || []).map((v) => ({
                    amount: v.total,
                    currency: v.currency,
                  }))
                )
              ).map(({ currency, total }) => (
                <p
                  className="suppliers-summary-number suppliers-summary-multi"
                  key={currency}
                >
                  {formatMoney(total, currency)}
                </p>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Search */}
      <FiltersBar
        onClear={() => {
          setSearchTerm("");
          setAccountFilter("all");
        }}
      >
        <SearchField value={searchTerm} onChange={setSearchTerm} />
        <SelectField
          label={ACCOUNT_LABEL}
          value={accountFilter}
          onChange={setAccountFilter}
          options={accounts}
        />
        <SortControl
          value={sortBy.field}
          onChange={(field) => setSortBy((prev) => ({ ...prev, field }))}
          options={[
            { value: "name", label: "اسم المورد" },
            { value: "contact", label: "معلومات الاتصال" },
            { value: "totalElements", label: "العناصر" },
            { value: "totalValue", label: "إجمالي القيمة" },
            { value: "lastOrderDate", label: "آخر طلبية" },
          ]}
          order={sortBy.order}
          onToggleOrder={() => handleSort(sortBy.field)}
        />
      </FiltersBar>

      {/* Suppliers — entity cards */}
      {paginatedSuppliers.length === 0 ? (
        <div className="spl-empty">
          <Package size={34} color="#D8CDBB" />
          <p>لا توجد موردين</p>
        </div>
      ) : (
        <div className="spl-grid">
          {paginatedSuppliers.map((supplier) => (
            <article
              key={supplier.id}
              className="spl-card"
              title="انقر لعرض التفاصيل"
              onClick={(e) => {
                if (
                  (e.target as HTMLElement).closest("button, a, input, select")
                )
                  return;
                handleViewSupplier(supplier);
              }}
            >
              <div className="spl-tab" title={supplier.name}>
                {supplier.name}
              </div>

              <div className="spl-lines">
                <div className="spl-line">
                  <span className="spl-line-label">الهاتف</span>
                  <span className="spl-dots" />
                  <span className="spl-line-val spl-ltr">
                    {supplier.phone || "—"}
                  </span>
                </div>
                {supplier.email && (
                  <div className="spl-line">
                    <span className="spl-line-label">البريد</span>
                    <span className="spl-dots" />
                    <span
                      className="spl-line-val spl-ltr"
                      title={supplier.email}
                    >
                      {supplier.email}
                    </span>
                  </div>
                )}
                {supplier.address && (
                  <div className="spl-line">
                    <span className="spl-line-label">العنوان</span>
                    <span className="spl-dots" />
                    <span className="spl-line-val" title={supplier.address}>
                      {supplier.address}
                    </span>
                  </div>
                )}
                <div className="spl-line">
                  <span className="spl-line-label">عدد العناصر</span>
                  <span className="spl-dots" />
                  <span className="spl-line-val">
                    {supplier.totalElements || 0}
                  </span>
                </div>
                <div className="spl-line">
                  <span className="spl-line-label">آخر طلبية</span>
                  <span className="spl-dots" />
                  <span className="spl-line-val">
                    {supplier.lastOrderDate
                      ? formatDate(supplier.lastOrderDate)
                      : "لا توجد طلبيات"}
                  </span>
                </div>
              </div>

              <div className="spl-total">
                <span className="spl-total-label">إجمالي القيمة</span>
                <b className="spl-bal">
                  {(supplier.valuesByCurrency || []).map(
                    ({ currency, total }) => (
                      <span className="spl-total-part" key={currency}>
                        {formatMoney(total, currency)}
                      </span>
                    )
                  )}
                </b>
              </div>

              {supplier.notes && (
                <div className="spl-notes">{supplier.notes}</div>
              )}

              <div className="spl-foot">
                <span className="spl-open">عرض التفاصيل ←</span>
                <div className="spl-actions">
                  <button
                    className="suppliers-action-btn view"
                    onClick={() => handleViewSupplier(supplier)}
                    title="عرض التفاصيل"
                  >
                    <Eye />
                  </button>
                  <button
                    className="suppliers-action-btn edit"
                    onClick={() => handleEditSupplier(supplier)}
                    title="تعديل"
                  >
                    <Edit />
                  </button>
                  <button
                    className="suppliers-action-btn delete"
                    onClick={() => handleDeleteSupplier(supplier)}
                    title="حذف"
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Pagination Controls */}
      {filteredSuppliers.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalItems={filteredSuppliers.length}
          itemsPerPage={itemsPerPage}
          onPageChange={handlePageChange}
          onItemsPerPageChange={handleItemsPerPageChange}
          itemLabel="مورد"
        />
      )}

      {/* Add Supplier Modal */}
      {showAddModal && (
        <div className="suppliers-modal-overlay">
          <div className="suppliers-modal" ref={addModalRef}>
            <div className="suppliers-modal-header">
              <h3>إضافة مورد جديد</h3>
              <button
                className="suppliers-close-btn"
                onClick={() => setShowAddModal(false)}
              >
                ×
              </button>
            </div>
            <div className="suppliers-modal-body">
              {addSuccess && (
                <div className="modal-success-banner">
                  <CheckCircle />
                  تمت الإضافة بنجاح
                </div>
              )}
              <div className="suppliers-form-group">
                <label>اسم المورد *</label>
                <input
                  type="text"
                  value={supplierForm.name}
                  onChange={(e) =>
                    setSupplierForm({ ...supplierForm, name: e.target.value })
                  }
                  placeholder="أدخل اسم المورد"
                  className="suppliers-form-input"
                />
              </div>

              <div className="suppliers-form-row">
                <div className="suppliers-form-group">
                  <label>رقم الهاتف (اختياري)</label>
                  <input
                    type="tel"
                    value={supplierForm.phone}
                    onChange={(e) =>
                      setSupplierForm({
                        ...supplierForm,
                        phone: e.target.value,
                      })
                    }
                    placeholder="أدخل رقم الهاتف"
                    className="suppliers-form-input"
                  />
                </div>
                <div className="suppliers-form-group">
                  <label>البريد الإلكتروني (اختياري)</label>
                  <input
                    type="email"
                    value={supplierForm.email}
                    onChange={(e) =>
                      setSupplierForm({
                        ...supplierForm,
                        email: e.target.value,
                      })
                    }
                    placeholder="أدخل البريد الإلكتروني"
                    className="suppliers-form-input"
                  />
                </div>
              </div>

              <div className="suppliers-form-group">
                <label>العنوان (اختياري)</label>
                <input
                  type="text"
                  value={supplierForm.address}
                  onChange={(e) =>
                    setSupplierForm({
                      ...supplierForm,
                      address: e.target.value,
                    })
                  }
                  placeholder="أدخل العنوان"
                  className="suppliers-form-input"
                />
              </div>

              <div className="suppliers-form-group">
                <label>ملاحظات (اختياري)</label>
                <textarea
                  value={supplierForm.notes}
                  onChange={(e) =>
                    setSupplierForm({ ...supplierForm, notes: e.target.value })
                  }
                  placeholder="أدخل ملاحظات (اختياري)"
                  className="suppliers-form-textarea"
                  rows={3}
                />
              </div>
            </div>
            <div className="suppliers-modal-footer">
              <button
                className="suppliers-btn-secondary"
                onClick={() => setShowAddModal(false)}
              >
                إلغاء
              </button>
              <button
                className="suppliers-btn-primary"
                onClick={() => runGuarded(handleAddSupplier)}
                disabled={submitting || !supplierForm.name.trim()}
              >
                إضافة المورد
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Supplier Modal */}
      {showEditModal && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <h3>تعديل المورد</h3>
              <button
                className="close-btn"
                onClick={() => setShowEditModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="suppliers-form-group">
                <label>اسم المورد *</label>
                <input
                  type="text"
                  value={supplierForm.name}
                  onChange={(e) =>
                    setSupplierForm({ ...supplierForm, name: e.target.value })
                  }
                  placeholder="أدخل اسم المورد"
                  className="suppliers-form-input"
                />
              </div>

              <div className="suppliers-form-row">
                <div className="suppliers-form-group">
                  <label>رقم الهاتف (اختياري)</label>
                  <input
                    type="tel"
                    value={supplierForm.phone}
                    onChange={(e) =>
                      setSupplierForm({
                        ...supplierForm,
                        phone: e.target.value,
                      })
                    }
                    placeholder="أدخل رقم الهاتف"
                    className="suppliers-form-input"
                  />
                </div>
                <div className="suppliers-form-group">
                  <label>البريد الإلكتروني (اختياري)</label>
                  <input
                    type="email"
                    value={supplierForm.email}
                    onChange={(e) =>
                      setSupplierForm({
                        ...supplierForm,
                        email: e.target.value,
                      })
                    }
                    placeholder="أدخل البريد الإلكتروني"
                    className="suppliers-form-input"
                  />
                </div>
              </div>

              <div className="suppliers-form-group">
                <label>العنوان (اختياري)</label>
                <input
                  type="text"
                  value={supplierForm.address}
                  onChange={(e) =>
                    setSupplierForm({
                      ...supplierForm,
                      address: e.target.value,
                    })
                  }
                  placeholder="أدخل العنوان"
                  className="suppliers-form-input"
                />
              </div>

              <div className="suppliers-form-group">
                <label>ملاحظات (اختياري)</label>
                <textarea
                  value={supplierForm.notes}
                  onChange={(e) =>
                    setSupplierForm({ ...supplierForm, notes: e.target.value })
                  }
                  placeholder="أدخل ملاحظات (اختياري)"
                  className="suppliers-form-textarea"
                  rows={3}
                />
              </div>
            </div>
            <div className="suppliers-modal-footer">
              <button
                className="suppliers-btn-secondary"
                onClick={() => setShowEditModal(false)}
              >
                إلغاء
              </button>
              <button
                className="suppliers-btn-primary"
                onClick={() => runGuarded(handleUpdateSupplier)}
                disabled={submitting || !supplierForm.name.trim()}
              >
                تحديث المورد
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal — typed "موافق" required */}
      {showDeleteModal && supplierToDelete && (
        <div className="modal-overlay">
          <div className="modal delete-modal">
            <div className="modal-header">
              <h3>تأكيد الحذف</h3>
              <button className="close-btn" onClick={closeDeleteModal}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <p>
                هل أنت متأكد من حذف المورد{" "}
                <strong>{supplierToDelete.name}</strong>؟
              </p>
              <p className="warning-text">
                سيتم حذف جميع دفعات المورد نهائياً، وسيتم إلغاء ربط المورد من
                عناصر الطلبات المرتبطة به — لا يمكن التراجع عن هذا الإجراء!
              </p>
              <div className="form-group">
                <label>اكتب "موافق" لتأكيد الحذف</label>
                <input
                  type="text"
                  className="form-input"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="موافق"
                  autoFocus
                />
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={closeDeleteModal}
                disabled={deleting}
              >
                إلغاء
              </button>
              <button
                className="btn-danger"
                onClick={confirmDeleteSupplier}
                disabled={deleting || deleteConfirmText.trim() !== "موافق"}
              >
                {deleting ? "جاري الحذف..." : "حذف المورد وجميع بياناته"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
