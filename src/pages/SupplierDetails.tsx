import React, { useState, useEffect, useMemo } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Package,
  User,
  Calendar,
  DollarSign,
  Printer,
  Search,
  Filter,
  SortAsc,
  SortDesc,
  Users,
  FileText,
  ExternalLink,
  AlertTriangle,
  Layers,
} from "lucide-react";
import {
  collection,
  getDocs,
  doc,
  getDoc,
  query,
  where,
  orderBy,
  DocumentData,
  DocumentSnapshot,
  QuerySnapshot,
} from "firebase/firestore";
import { db } from "../config/firebase";
import { fetchCacheFirst, fetchDocsCacheFirst } from "../utils/cacheFirst";
import { subscribeAll, subscribeDocs } from "../utils/live";
import { formatItemDate, getItemDateIso } from "../utils/itemDate";
import { matchesSearch } from "../utils/search";
import {
  Currency,
  formatMoney,
  formatTotalsByCurrency,
  normalizeCurrency,
  sumByCurrency,
} from "../utils/currency";
import {
  ACCOUNT_FORMS,
  ACCOUNT_LABEL,
  accountKeyOf,
  accountOptions,
  buildBreakdown,
  countLabel,
  GroupBy,
  ITEM_FORMS,
  ORDER_FORMS,
} from "../utils/supplierAccounts";
import { Pagination } from "../components/Pagination";
import {
  FiltersBar,
  SearchField,
  SelectField,
  DateField,
} from "../components/Filters";

import "./SupplierDetails.css";

interface Supplier {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  createdAt: string;
}

interface SupplierElement {
  id: string;
  supplierId: string;
  supplierName: string;
  orderId: string;
  orderTitle: string;
  /** False when the order document is gone — the item outlived it. */
  orderExists: boolean;
  customerId: string;
  customerName: string;
  elementName: string;
  elementType: string;
  quantity: number;
  unit: string;
  itemDate?: string;
  unitPrice: number;
  totalPrice: number;
  /** The order line's own currency — nothing here is converted. */
  currency?: Currency;
  orderDate: string;
  notes?: string;
}

export function SupplierDetails() {
  const { supplierId } = useParams<{ supplierId: string }>();
  const navigate = useNavigate();
  // The suppliers list hands the account over in the URL when it was
  // filtered to one, so the page opens on the same question.
  const [searchParams] = useSearchParams();
  const [supplier, setSupplier] = useState<Supplier | null>(null);
  const [elements, setElements] = useState<SupplierElement[]>([]);
  const [filteredElements, setFilteredElements] = useState<SupplierElement[]>(
    []
  );
  const [paginatedElements, setPaginatedElements] = useState<SupplierElement[]>(
    []
  );
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [filters, setFilters] = useState({
    type: "all",
    customer: searchParams.get("customer") || "all",
    dateFrom: "",
    dateTo: "",
  });
  // Which way the breakdown panel below the totals is cut. A supplier
  // serves several accounts at once, so "how much of this came out for
  // X" is a question the flat item list cannot answer.
  const [groupBy, setGroupBy] = useState<GroupBy>("customer");
  const [sortBy, setSortBy] = useState({
    field: "orderDate",
    order: "desc" as "asc" | "desc",
  });

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [totalPages, setTotalPages] = useState(0);

  useEffect(() => {
    if (!supplierId) return;
    setLoading(true);

    // Live subscriptions: instant paint from the persistent cache, then
    // the server, then every later change (own writes appear at once).
    // The supplier doc and the collections both depend only on the route
    // param, so they are subscribed to concurrently. The spinner is only
    // cleared once BOTH have painted — clearing it after the elements
    // alone would flash the "supplier not found" screen while the
    // supplier doc is still in flight.
    let supplierPainted = false;
    let elementsPainted = false;
    const onFirstPaint = () => {
      if (supplierPainted && elementsPainted) {
        setLoading(false);
      }
    };

    const unsubscribeSupplier = subscribeDocs(
      [doc(db, "suppliers", supplierId)],
      applySupplierSnapshot,
      () => {
        supplierPainted = true;
        onFirstPaint();
      },
      (error) => console.error("Error fetching supplier data:", error)
    );

    const unsubscribeElements = subscribeAll(
      [
        collection(db, "orderItems"),
        collection(db, "orders"),
        collection(db, "customers"),
      ],
      applyElementSnapshots,
      () => {
        elementsPainted = true;
        onFirstPaint();
      },
      (error) => console.error("Error fetching supplier data:", error)
    );

    return () => {
      unsubscribeSupplier();
      unsubscribeElements();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId]);

  useEffect(() => {
    applyFiltersAndSort();
  }, [elements, searchTerm, filters, sortBy, currentPage, itemsPerPage]);

  // Any change to the search, the filters or the sort restarts from page 1
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, filters, sortBy]);

  // Both apply functions run once from the local cache (instant paint) and
  // again with the server result. They must fully replace state, never append.
  const applySupplierSnapshot = ([
    supplierDoc,
  ]: Array<DocumentSnapshot<DocumentData>>) => {
    // Fetch supplier details
    if (supplierDoc.exists()) {
      const supplierData = {
        id: supplierDoc.id,
        ...supplierDoc.data(),
      } as Supplier;
      setSupplier(supplierData);
    } else {
      alert("المورد غير موجود");
      navigate("/suppliers");
      return;
    }
  };

  const applyElementSnapshots = (
    snapshots: Array<QuerySnapshot<DocumentData>>
  ) => {
    const [orderItemsSnapshot, ordersSnapshot, customersSnapshot] = snapshots;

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
      if (itemData.supplierId === supplierId) {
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
          orderExists: Boolean(orderData),
          customerId: customerId || "",
          customerName: customerData?.name || "عميل غير معروف",
          elementName: itemData.name,
          elementType: itemData.type,
          quantity: itemData.quantity,
          unit: itemData.unit,
          itemDate: itemData.itemDate,
          unitPrice: itemData.unitPrice,
          totalPrice: itemData.total,
          currency: normalizeCurrency(itemData.currency),
          orderDate: orderData?.date || itemData.createdAt,
          notes: itemData.notes,
        });
      }
    });

    setElements(elementsData);
  };

  const applyFiltersAndSort = () => {
    let filtered = [...elements];

    // Apply search
    if (searchTerm) {
      filtered = filtered.filter((element) =>
        matchesSearch(element, searchTerm)
      );
    }

    // Apply account filter — one customer/project out of the several
    // this supplier delivers to
    if (filters.customer !== "all") {
      filtered = filtered.filter(
        (element) => accountKeyOf(element) === filters.customer
      );
    }

    // Apply type filter
    if (filters.type !== "all") {
      filtered = filtered.filter(
        (element) => element.elementType === filters.type
      );
    }

    // Apply date filters
    if (filters.dateFrom) {
      filtered = filtered.filter(
        (element) => new Date(element.orderDate) >= new Date(filters.dateFrom)
      );
    }
    if (filters.dateTo) {
      filtered = filtered.filter(
        (element) => new Date(element.orderDate) <= new Date(filters.dateTo)
      );
    }

    // Apply sorting
    filtered.sort((a, b) => {
      let aValue: any;
      let bValue: any;

      if (sortBy.field === "itemDate") {
        // The item-date column renders the resolved ISO date (real
        // itemDate or a parsed legacy unit) — sort on that same value.
        aValue = getItemDateIso(a);
        bValue = getItemDateIso(b);
      } else {
        aValue = a[sortBy.field as keyof SupplierElement];
        bValue = b[sortBy.field as keyof SupplierElement];
      }

      if (sortBy.field === "orderDate") {
        aValue = new Date(aValue).getTime();
        bValue = new Date(bValue).getTime();
      } else if (
        sortBy.field === "quantity" ||
        sortBy.field === "unitPrice" ||
        sortBy.field === "totalPrice"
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

    setFilteredElements(filtered);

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
    setPaginatedElements(paginated);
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


  /** Built from every item, not the filtered ones, so narrowing to one
   *  account does not empty the list you narrowed with. */
  const accounts = useMemo(() => accountOptions(elements), [elements]);

  /**
   * The account can also arrive in the URL, where it may name one this
   * supplier never delivered to. Left as-is the dropdown would show
   * "all" while the page silently showed nothing, so fall back once the
   * items are in.
   */
  useEffect(() => {
    if (elements.length === 0 || filters.customer === "all") return;
    if (!accounts.some((option) => option.value === filters.customer)) {
      setFilters((prev) => ({ ...prev, customer: "all" }));
    }
  }, [accounts, elements.length, filters.customer]);

  /** The breakdown follows the filters, so picking one account and then
   *  switching to the order cut shows that account's orders alone. */
  const breakdown = useMemo(
    () => buildBreakdown(filteredElements, groupBy),
    [filteredElements, groupBy]
  );

  const selectedAccountName =
    filters.customer === "all"
      ? ""
      : accounts.find((o) => o.value === filters.customer)?.label || "";

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-GB");
  };

  const printSupplierElements = () => {
    try {
      const printWindow = window.open("", "_blank");
      if (printWindow) {
        printWindow.document.write(`
          <!DOCTYPE html>
          <html dir="rtl" lang="ar">
          <head>
            <meta charset="UTF-8">
            <title>تفاصيل المورد - ${supplier?.name}</title>
            <style>
              body { font-family: Arial, sans-serif; margin: 20px; direction: rtl; }
              .header { text-align: center; margin-bottom: 30px; border-bottom: 2px solid #2b241c; padding-bottom: 20px; }
              .supplier-info { background-color: #faf6ee; padding: 15px; border-radius: 8px; margin-bottom: 20px; }
              table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
              th, td { border: 1px solid #d8cdbb; padding: 8px; text-align: right; }
              th { background-color: #f0eae0; font-weight: bold; }
              .summary { margin-top: 20px; padding: 15px; background-color: #faf6ee; border-radius: 8px; }
              .scope { margin: 0 0 12px; font-size: 13px; }
              .breakdown { margin-bottom: 24px; }
              .breakdown h3 { margin-bottom: 8px; }
              .breakdown tfoot td { font-weight: bold; background-color: #f0eae0; }
              @media print { body { margin: 0; } }
            </style>
          </head>
          <body>
            <div class="header">
              <h1>تفاصيل المورد: ${supplier?.name}</h1>
              <p>تم طباعة هذا التقرير في: ${new Date().toLocaleDateString("en-GB")}</p>
            </div>
            <div class="supplier-info">
              <h3>معلومات المورد</h3>
              <p><strong>الاسم:</strong> ${supplier?.name}</p>
              ${
                supplier?.phone
                  ? `<p><strong>الهاتف:</strong> ${supplier.phone}</p>`
                  : ""
              }
              ${
                supplier?.email
                  ? `<p><strong>البريد الإلكتروني:</strong> ${supplier.email}</p>`
                  : ""
              }
              ${
                supplier?.address
                  ? `<p><strong>العنوان:</strong> ${supplier.address}</p>`
                  : ""
              }
              ${
                supplier?.notes
                  ? `<p><strong>ملاحظات:</strong> ${supplier.notes}</p>`
                  : ""
              }
            </div>
            ${
              filters.customer !== "all"
                ? `<p class="scope"><strong>مقصور على:</strong> ${selectedAccountName}</p>`
                : ""
            }
            <div class="breakdown">
              <h3>المسحوب ${
                groupBy === "customer" ? `حسب ${ACCOUNT_LABEL}` : "حسب الطلب"
              }</h3>
              <table>
                <thead>
                  <tr>
                    <th>${groupBy === "customer" ? ACCOUNT_LABEL : "الطلب"}</th>
                    ${
                      groupBy === "order"
                        ? `<th>${ACCOUNT_LABEL}</th><th>التاريخ</th>`
                        : ""
                    }
                    <th class="num">عدد العناصر</th>
                    <th class="num">الإجمالي</th>
                  </tr>
                </thead>
                <tbody>
                  ${breakdown
                    .map(
                      (group) => `
                    <tr>
                      <td>${group.name}</td>
                      ${
                        groupBy === "order"
                          ? `<td>${group.subtitle || "-"}</td><td>${
                              group.date ? formatDate(group.date) : "-"
                            }</td>`
                          : ""
                      }
                      <td class="num">${group.count}</td>
                      <td class="num">${group.totals
                        .map(({ currency, total }) =>
                          formatMoney(total, currency)
                        )
                        .join(" + ")}</td>
                    </tr>
                  `
                    )
                    .join("")}
                </tbody>
                <tfoot>
                  <tr>
                    <td colspan="${groupBy === "order" ? 3 : 1}">الإجمالي</td>
                    <td class="num">${filteredElements.length}</td>
                    <td class="num">${formatTotalsByCurrency(
                      filteredElements.map((e) => ({
                        amount: e.totalPrice,
                        currency: e.currency,
                      }))
                    )}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <h3>تفاصيل العناصر</h3>
            <table>
              <thead>
                                 <tr>
                   <th>التاريخ</th>
                   <th>الطلب</th>
                   <th>العميل</th>
                   <th>اسم العنصر</th>
                   <th>النوع</th>
                   <th>الكمية</th>
                   <th>التاريخ</th>
                   <th>سعر الوحدة</th>
                   <th>الإجمالي</th>
                   <th>ملاحظات</th>
                 </tr>
              </thead>
              <tbody>
                ${filteredElements
                  .map(
                    (element) => `
                                     <tr>
                     <td>${formatDate(element.orderDate)}</td>
                     <td>${element.orderTitle}</td>
                     <td>${element.customerName}</td>
                     <td>${element.elementName}</td>
                     <td>${element.elementType}</td>
                     <td>${element.quantity}</td>
                     <td>${formatItemDate(element)}</td>
                     <td>${formatMoney(
                       element.unitPrice,
                       element.currency
                     )}</td>
                     <td>${formatMoney(
                       element.totalPrice,
                       element.currency
                     )}</td>
                     <td>${element.notes || "-"}</td>
                   </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
            <div class="summary">
              <h3>ملخص</h3>
              <p><strong>إجمالي العناصر:</strong> ${filteredElements.length}</p>
              <p><strong>إجمالي القيمة:</strong> ${formatTotalsByCurrency(
                filteredElements.map((e) => ({
                  amount: e.totalPrice,
                  currency: e.currency,
                }))
              )}</p>
              ${sumByCurrency(
                filteredElements.map((e) => ({
                  amount: e.totalPrice,
                  currency: e.currency,
                }))
              )
                .map(({ currency, total }) => {
                  const count = filteredElements.filter(
                    (e) => normalizeCurrency(e.currency) === currency
                  ).length;
                  return `<p><strong>متوسط سعر العنصر (${currency}):</strong> ${formatMoney(
                    count > 0 ? total / count : 0,
                    currency
                  )}</p>`;
                })
                .join("")}
            </div>
          </body>
          </html>
        `);
        printWindow.document.close();
        printWindow.print();
      }
    } catch (error) {
      console.error("Error printing supplier elements:", error);
      alert("حدث خطأ أثناء الطباعة");
    }
  };

  if (loading) {
    return (
      <div className="supplier-details-container">
        <div className="supplier-details-loading-spinner">
          <div className="supplier-details-spinner"></div>
          <p>جاري تحميل تفاصيل المورد...</p>
        </div>
      </div>
    );
  }

  if (!supplier) {
    return (
      <div className="supplier-details-container">
        <div className="supplier-details-error-message">
          <h2>المورد غير موجود</h2>
          <button
            onClick={() => navigate("/suppliers")}
            className="supplier-details-btn-primary"
          >
            العودة إلى الموردين
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="supplier-details-container">
      {/* Header */}
      <div className="supplier-details-header">
        <div className="supplier-details-header-content">
          <button
            className="supplier-details-back-btn"
            onClick={() => navigate("/suppliers")}
            title="العودة إلى الموردين"
          >
            <ArrowLeft className="btn-icon" />
          </button>
          <div className="supplier-details-header-info">
            <h1>{supplier.name}</h1>
            <p>تفاصيل جميع العناصر الموردة</p>
          </div>
        </div>
        <div className="supplier-details-header-actions">
          <button
            className="supplier-details-print-btn"
            onClick={printSupplierElements}
            title="طباعة تفاصيل المورد"
          >
            <Printer className="btn-icon" />
            طباعة
          </button>
        </div>
      </div>

      {/* Supplier Info Card */}
      <div className="supplier-details-info-card">
        <div className="supplier-details-avatar">
          <User className="supplier-details-avatar-icon" />
        </div>
        <div className="supplier-details-info">
          <h3>{supplier.name}</h3>
          <div className="supplier-details-contact-details">
            {supplier.phone && (
              <div className="supplier-details-contact-item">
                <span className="supplier-details-contact-label">هاتف:</span>
                <span className="supplier-details-contact-value">
                  {supplier.phone}
                </span>
              </div>
            )}
            {supplier.email && (
              <div className="supplier-details-contact-item">
                <span className="supplier-details-contact-label">بريد:</span>
                <span className="supplier-details-contact-value">
                  {supplier.email}
                </span>
              </div>
            )}
            {supplier.address && (
              <div className="supplier-details-contact-item">
                <span className="supplier-details-contact-label">عنوان:</span>
                <span className="supplier-details-contact-value">
                  {supplier.address}
                </span>
              </div>
            )}
            {supplier.notes && (
              <div className="supplier-details-contact-item">
                <span className="supplier-details-contact-label">ملاحظات:</span>
                <span className="supplier-details-contact-value">
                  {supplier.notes}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="supplier-details-summary-section">
        <div className="supplier-details-summary-cards">
          <div className="supplier-details-summary-card">
            <div className="supplier-details-summary-icon">
              <Package />
            </div>
            <div className="supplier-details-summary-content">
              <h3>إجمالي العناصر</h3>
              <p className="supplier-details-summary-number">
                {filteredElements.length}
              </p>
            </div>
          </div>
          <div className="supplier-details-summary-card">
            <div className="supplier-details-summary-icon">
              <DollarSign />
            </div>
            <div className="supplier-details-summary-content">
              <h3>إجمالي القيمة</h3>
              {sumByCurrency(
                filteredElements.map((e) => ({
                  amount: e.totalPrice,
                  currency: e.currency,
                }))
              ).map(({ currency, total }) => (
                <p
                  className="supplier-details-summary-number supplier-details-summary-multi"
                  key={currency}
                >
                  {formatMoney(total, currency)}
                </p>
              ))}
            </div>
          </div>
          <div className="supplier-details-summary-card">
            <div className="supplier-details-summary-icon">
              <Calendar />
            </div>
            <div className="supplier-details-summary-content">
              <h3>متوسط سعر العنصر</h3>
              {/* Averaged within each currency, over the lines that use
                  it — never across currencies. */}
              {sumByCurrency(
                filteredElements.map((e) => ({
                  amount: e.totalPrice,
                  currency: e.currency,
                }))
              ).map(({ currency, total }) => {
                const count = filteredElements.filter(
                  (e) => normalizeCurrency(e.currency) === currency
                ).length;
                return (
                  <p
                    className="supplier-details-summary-number supplier-details-summary-multi"
                    key={currency}
                  >
                    {formatMoney(count > 0 ? total / count : 0, currency)}
                  </p>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Search and Filters */}
      <FiltersBar
        onClear={() => {
          setSearchTerm("");
          setFilters({
            type: "all",
            customer: "all",
            dateFrom: "",
            dateTo: "",
          });
        }}
      >
        <SearchField value={searchTerm} onChange={setSearchTerm} />
        <SelectField
          label={ACCOUNT_LABEL}
          value={filters.customer}
          onChange={(customer) => setFilters({ ...filters, customer })}
          options={accounts}
        />
        <SelectField
          label="النوع"
          value={filters.type}
          onChange={(type) => setFilters({ ...filters, type })}
          options={[
            { value: "all", label: "جميع الأنواع" },
            ...Array.from(new Set(elements.map((e) => e.elementType))).map(
              (type) => ({ value: type, label: type })
            ),
          ]}
        />
        <DateField
          label="من تاريخ"
          value={filters.dateFrom}
          onChange={(dateFrom) => setFilters({ ...filters, dateFrom })}
        />
        <DateField
          label="إلى تاريخ"
          value={filters.dateTo}
          onChange={(dateTo) => setFilters({ ...filters, dateTo })}
        />
      </FiltersBar>

      {/* Breakdown — the same filtered items, totalled per account or per
          order. A supplier usually delivers to several accounts at once,
          and the flat list below cannot say how much went to each. */}
      {filteredElements.length > 0 && (
        <section className="sd-breakdown">
          <header className="sd-bd-head">
            <h3 className="sd-bd-title">
              <Layers size={15} aria-hidden="true" />
              المسحوب {groupBy === "customer" ? `حسب ${ACCOUNT_LABEL}` : "حسب الطلب"}
              {selectedAccountName && (
                <span className="sd-bd-scope">({selectedAccountName})</span>
              )}
            </h3>
            <div className="sd-bd-switch" role="group" aria-label="طريقة التجميع">
              <button
                type="button"
                className={`sd-bd-tab ${
                  groupBy === "customer" ? "is-on" : ""
                }`}
                onClick={() => setGroupBy("customer")}
              >
                حسب {ACCOUNT_LABEL}
              </button>
              <button
                type="button"
                className={`sd-bd-tab ${groupBy === "order" ? "is-on" : ""}`}
                onClick={() => setGroupBy("order")}
              >
                حسب الطلب
              </button>
            </div>
          </header>

          <ul className="sd-bd-rows">
            {breakdown.map((group) => {
              // Clicking an account narrows the whole page to it; clicking
              // an order opens it, which is where its items are edited.
              const clickable =
                groupBy === "customer"
                  ? filters.customer !== group.key
                  : Boolean(group.orderExists);
              const onActivate = () => {
                if (groupBy === "customer") {
                  setFilters({ ...filters, customer: group.key });
                } else if (group.orderExists) {
                  navigate(`/orders/${group.orderId}`);
                }
              };
              return (
                <li
                  key={group.key}
                  className={`sd-bd-row ${clickable ? "is-clickable" : ""} ${
                    group.orderExists === false ? "is-gone" : ""
                  }`}
                  onClick={clickable ? onActivate : undefined}
                  title={
                    clickable
                      ? groupBy === "customer"
                        ? "عرض عناصر هذا الحساب وحده"
                        : "فتح الطلب"
                      : undefined
                  }
                >
                  <div className="sd-bd-who">
                    <span className="sd-bd-name">{group.name}</span>
                    {group.subtitle && (
                      <span className="sd-bd-sub">
                        {group.subtitle}
                        {group.date ? ` · ${formatDate(group.date)}` : ""}
                      </span>
                    )}
                  </div>
                  <span className="sd-bd-dots" />
                  <span className="sd-bd-count">
                    {countLabel(group.count, ITEM_FORMS)}
                  </span>
                  <span className="sd-bd-total">
                    {group.totals.map(({ currency, total }) => (
                      <span className="sd-bd-money" key={currency}>
                        {formatMoney(total, currency)}
                      </span>
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>

          <footer className="sd-bd-foot">
            <span className="sd-bd-foot-label">
              الإجمالي —{" "}
              {countLabel(
                breakdown.length,
                groupBy === "customer" ? ACCOUNT_FORMS : ORDER_FORMS
              )}
            </span>
            <span className="sd-bd-total">
              {sumByCurrency(
                filteredElements.map((e) => ({
                  amount: e.totalPrice,
                  currency: e.currency,
                }))
              ).map(({ currency, total }) => (
                <span className="sd-bd-money" key={currency}>
                  {formatMoney(total, currency)}
                </span>
              ))}
            </span>
          </footer>
        </section>
      )}

      {/* Elements Table */}
      <div className="supplier-details-table-container">
        <table className="supplier-details-elements-table">
          <thead>
            <tr>
              <th
                onClick={() => handleSort("orderDate")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Calendar className="supplier-details-th-icon" />
                  التاريخ
                  {getSortIcon("orderDate")}
                </div>
              </th>
              <th
                onClick={() => handleSort("orderTitle")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Package className="supplier-details-th-icon" />
                  الطلب
                  {getSortIcon("orderTitle")}
                </div>
              </th>
              <th
                onClick={() => handleSort("customerName")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Users className="supplier-details-th-icon" />
                  العميل
                  {getSortIcon("customerName")}
                </div>
              </th>
              <th
                onClick={() => handleSort("elementName")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Package className="supplier-details-th-icon" />
                  اسم العنصر
                  {getSortIcon("elementName")}
                </div>
              </th>
              <th
                onClick={() => handleSort("elementType")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Package className="supplier-details-th-icon" />
                  النوع
                  {getSortIcon("elementType")}
                </div>
              </th>
              <th
                onClick={() => handleSort("quantity")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Package className="supplier-details-th-icon" />
                  الكمية
                  {getSortIcon("quantity")}
                </div>
              </th>
              <th
                onClick={() => handleSort("itemDate")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <Calendar className="supplier-details-th-icon" />
                  التاريخ
                  {getSortIcon("itemDate")}
                </div>
              </th>
              <th
                onClick={() => handleSort("unitPrice")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <DollarSign className="supplier-details-th-icon" />
                  سعر الوحدة
                  {getSortIcon("unitPrice")}
                </div>
              </th>
              <th
                onClick={() => handleSort("totalPrice")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <DollarSign className="supplier-details-th-icon" />
                  الإجمالي
                  {getSortIcon("totalPrice")}
                </div>
              </th>
              <th
                onClick={() => handleSort("notes")}
                className="sortable th-sortable"
              >
                <div className="supplier-details-th-content">
                  <FileText className="supplier-details-th-icon" />
                  ملاحظات
                  {getSortIcon("notes")}
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            {paginatedElements.length === 0 ? (
              <tr>
                <td colSpan={10} className="supplier-details-no-data">
                  لا توجد عناصر
                </td>
              </tr>
            ) : (
              paginatedElements.map((element) => (
                <tr key={element.id} className="supplier-details-element-row">
                  <td>{formatDate(element.orderDate)}</td>
                  <td>
                    <div className="supplier-details-order-info">
                      {/* The rows here are order items; they are edited on
                          the order's own page, so the title links there.
                          An item can outlive its order, and a link to a
                          deleted order only leads to "لم يتم العثور على
                          الطلب" — so say so instead of offering one. */}
                      {element.orderExists ? (
                        <button
                          type="button"
                          className="supplier-details-order-title supplier-details-order-link"
                          onClick={() => navigate(`/orders/${element.orderId}`)}
                          title="فتح الطلب لتعديل العنصر"
                        >
                          {element.orderTitle}
                          <ExternalLink size={13} aria-hidden="true" />
                        </button>
                      ) : (
                        <span
                          className="supplier-details-order-title supplier-details-order-gone"
                          title="تم حذف الطلب الذي ينتمي إليه هذا العنصر"
                        >
                          <AlertTriangle size={13} aria-hidden="true" />
                          الطلب محذوف
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-customer-info">
                      <span className="supplier-details-customer-name">
                        {element.customerName}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-element-info">
                      <span className="supplier-details-element-name">
                        {element.elementName}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-type-badge">
                      {element.elementType}
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-quantity-info">
                      <span className="supplier-details-quantity-number">
                        {element.quantity}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-unit-info">
                      <span className="supplier-details-unit-text">
                        {formatItemDate(element)}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-unit-price">
                      {formatMoney(element.unitPrice, element.currency)}
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-total-price">
                      {formatMoney(element.totalPrice, element.currency)}
                    </div>
                  </td>
                  <td>
                    <div className="supplier-details-element-notes">
                      {element.notes || "-"}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Controls */}
      {filteredElements.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalItems={filteredElements.length}
          itemsPerPage={itemsPerPage}
          onPageChange={handlePageChange}
          onItemsPerPageChange={handleItemsPerPageChange}
          itemLabel="عنصر"
        />
      )}
    </div>
  );
}
