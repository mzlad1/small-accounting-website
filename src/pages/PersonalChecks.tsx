import React, { useState, useEffect, useRef } from "react";
import {
  Plus,
  Search,
  Filter,
  Eye,
  DollarSign,
  User,
  Calendar,
  CreditCard,
  CheckCircle,
  Clock,
  XCircle,
  AlertCircle,
  SortAsc,
  SortDesc,
  Edit,
  Trash2,
  Printer,
  Upload,
  Landmark,
} from "lucide-react";
import {
  collection,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  doc,
  query,
  where,
  orderBy,
  DocumentData,
  QuerySnapshot,
} from "firebase/firestore";
import { db } from "../config/firebase";
import { fetchCacheFirst } from "../utils/cacheFirst";
import {
  addInterval,
  buildCheckSeries,
  duplicateSeriesNumbers,
  incompleteSeriesRows,
  incrementCheckNumber,
  resizeCheckSeries,
  SeriesInterval,
} from "../utils/checkSeries";
import { subscribeAll } from "../utils/live";
import { matchesSearch } from "../utils/search";
import { FEATURES } from "../config/features";
import {
  CURRENCY_OPTIONS,
  Currency,
  DEFAULT_CURRENCY,
  currencySymbol,
  formatMoney,
  normalizeCurrency,
  sumByCurrency,
} from "../utils/currency";
import { Pagination } from "../components/Pagination";
import {
  FiltersBar,
  SearchField,
  SelectField,
  DateField,
  SortControl,
} from "../components/Filters";
import "./PersonalChecks.css";
import { useSubmitGuard } from "../utils/submitGuard";

interface PersonalCheck {
  id: string;
  payee: string;
  checkNumber: string;
  bank: string;
  amount: number;
  currency: Currency;
  dueDate: string;
  status: "pending" | "paid" | "returned" | "overdue" | "undefined";
  notes?: string;
  autoPaid?: boolean;
  autoPaidAt?: string;
  createdAt: string;
}

// This page has offered شيقل/دولار to every project since long before the
// multi-currency work, so those two always stay. The dinar is part of that
// work and is only offered where it was asked for.
const personalCheckCurrencies = FEATURES.multiCurrency
  ? CURRENCY_OPTIONS
  : CURRENCY_OPTIONS.filter((option) => option.value !== "دينار أردني");

export function PersonalChecks() {
  const [submitting, runGuarded] = useSubmitGuard();
  const [checks, setChecks] = useState<PersonalCheck[]>([]);
  const [filteredChecks, setFilteredChecks] = useState<PersonalCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [filters, setFilters] = useState({
    status: "all",
    dueDateFilter: "all",
    dateFrom: "",
    dateTo: "",
  });
  const [sortBy, setSortBy] = useState({
    field: "dueDate",
    order: "asc" as "asc" | "desc",
  });
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importProgress, setImportProgress] = useState(0);
  const [importing, setImporting] = useState(false);
  const [selectedCheck, setSelectedCheck] = useState<PersonalCheck | null>(
    null
  );

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [checksPerPage, setChecksPerPage] = useState(20);
  const [checkForm, setCheckForm] = useState({
    payee: "",
    checkNumber: "",
    bank: "",
    amount: 0,
    currency: DEFAULT_CURRENCY as Currency,
    dueDate: new Date().toISOString().split("T")[0],
    notes: "",
  });

  // Add-modal: focus the first field on open, and keep the dialog open
  // after a successful add so several checks can be entered in a row.
  const addModalRef = useRef<HTMLDivElement | null>(null);
  const [addSuccess, setAddSuccess] = useState(false);
  const [seriesEnabled, setSeriesEnabled] = useState(false);
  const [seriesCount, setSeriesCount] = useState(6);
  const [seriesInterval, setSeriesInterval] = useState<SeriesInterval>("month");
  const [addSuccessCount, setAddSuccessCount] = useState(1);
  // Guards the save. Without it a second click while the first write
  // is still in flight runs the whole series again — one double-click
  // once produced 41 duplicate cheques.
  const [addingCheck, setAddingCheck] = useState(false);
  // Remembers the template the current rows were built from, so a
  // count change can be told apart from a template change.
  const seriesTemplateRef = useRef("");
  const [seriesEntries, setSeriesEntries] = useState<
    Array<{ checkNumber: string; dueDate: string; amount: number }>
  >([]);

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
      setSeriesEnabled(false);
      focusFirstField();
    }
  }, [showAddModal]);

  // Regenerate the editable series whenever the template inputs change
  // (manual per-row edits below survive until a template input changes)
  useEffect(() => {
    if (
      !seriesEnabled ||
      !checkForm.checkNumber ||
      !checkForm.dueDate ||
      !/\d/.test(checkForm.checkNumber)
    ) {
      setSeriesEntries([]);
      return;
    }
    // Only a change to the TEMPLATE (first number, first date, interval)
    // rebuilds the list. Changing the count grows or trims it instead, so
    // the rows already corrected by hand survive — a real cheque book
    // skips numbers, and rebuilding threw that work away.
    const signature = `${checkForm.checkNumber}|${checkForm.dueDate}|${seriesInterval}`;
    const templateChanged = seriesTemplateRef.current !== signature;
    seriesTemplateRef.current = signature;

    setSeriesEntries((prev) => {
      if (templateChanged || prev.length === 0) {
        return buildCheckSeries(
          checkForm.checkNumber,
          checkForm.dueDate,
          seriesCount,
          seriesInterval
        ).map((entry) => ({ ...entry, amount: checkForm.amount }));
      }
      return resizeCheckSeries(prev, seriesCount, seriesInterval, (last, step) => ({
        checkNumber: incrementCheckNumber(last.checkNumber, step),
        dueDate: addInterval(last.dueDate, seriesInterval, step),
        amount: last.amount,
      }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    seriesEnabled,
    seriesCount,
    seriesInterval,
    checkForm.checkNumber,
    checkForm.dueDate,
  ]);

  // The shared amount only refills the amounts; it must not touch the
  // numbers or dates, which may have been corrected row by row.
  useEffect(() => {
    setSeriesEntries((prev) =>
      prev.map((entry) => ({ ...entry, amount: checkForm.amount }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkForm.amount]);

  const updateSeriesEntry = (
    index: number,
    field: "checkNumber" | "dueDate" | "amount",
    value: string
  ) => {
    // A native date input reports "" for every half-typed date — the day
    // is set but the month is not, and so on. Letting that through blanks
    // the row silently, and the save then refuses for a row the person
    // cannot see. Keep the last good date and let them finish typing.
    if (field === "dueDate" && !value) return;
    setSeriesEntries((prev) =>
      prev.map((entry, i) =>
        i === index
          ? {
              ...entry,
              [field]: field === "amount" ? parseFloat(value) || 0 : value,
            }
          : entry
      )
    );
  };

  const removeSeriesEntry = (index: number) => {
    setSeriesEntries((prev) => prev.filter((_, i) => i !== index));
  };


  useEffect(() => {
    setLoading(true);
    // Live subscription: instant paint from the persistent cache, then
    // the server, then every later change (own writes appear at once).
    const unsubscribe = subscribeAll(
      [query(collection(db, "personalChecks"), orderBy("dueDate", "asc"))],
      applySnapshots,
      () => setLoading(false),
      (error) => console.error("Error fetching data:", error)
    );
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyFiltersAndSort();
  }, [checks, searchTerm, filters, sortBy]);

  // Detect table overflow and add visual hint
  useEffect(() => {
    const tableContainer = document.querySelector(".personal-table-container");
    if (tableContainer) {
      const checkOverflow = () => {
        const hasOverflow =
          tableContainer.scrollWidth > tableContainer.clientWidth;
        if (hasOverflow) {
          tableContainer.classList.add("overflowing");
        } else {
          tableContainer.classList.remove("overflowing");
        }
      };

      checkOverflow();
      window.addEventListener("resize", checkOverflow);

      return () => window.removeEventListener("resize", checkOverflow);
    }
  }, [filteredChecks]); // Re-check when filtered checks change

  const applySnapshots = (
    snapshots: Array<QuerySnapshot<DocumentData>>,
    fromCache = false
  ) => {
    const [checksSnapshot] = snapshots;

    const checksData: PersonalCheck[] = [];
    checksSnapshot.forEach((checkDoc) => {
      const checkData = checkDoc.data();
      const check: PersonalCheck = {
        id: checkDoc.id,
        payee: checkData.payee,
        checkNumber: checkData.checkNumber,
        bank: checkData.bank,
        amount: checkData.amount,
        currency: normalizeCurrency(checkData.currency),
        dueDate: checkData.dueDate,
        status: checkData.status,
        notes: checkData.notes,
        autoPaid: checkData.autoPaid,
        autoPaidAt: checkData.autoPaidAt,
        createdAt: checkData.createdAt,
      };

      // Auto-mark as paid if due date has passed
      if (
        (check.status === "pending" || check.status === "undefined") &&
        new Date(check.dueDate) < new Date()
      ) {
        check.status = "paid";
        // Update the status in the database — server pass only, so the
        // write doesn't fire twice per load (apply runs cache + server)
        if (!fromCache) {
          updateDoc(doc(db, "personalChecks", checkDoc.id), {
            status: "paid",
            autoPaid: true,
            autoPaidAt: new Date().toISOString(),
          }).catch((error) => {
            console.error("Error auto-updating personal check status:", error);
          });
        }
      }

      checksData.push(check);
    });
    setChecks(checksData);
  };

  const applyFiltersAndSort = () => {
    let filtered = [...checks];

    // Apply search
    if (searchTerm) {
      filtered = filtered.filter((check) => matchesSearch(check, searchTerm));
    }

    // Apply status filter
    if (filters.status !== "all") {
      filtered = filtered.filter((check) => check.status === filters.status);
    }

    // Apply due date filters
    if (filters.dueDateFilter !== "all") {
      const today = new Date();
      const startOfDay = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate()
      );

      switch (filters.dueDateFilter) {
        case "today":
          filtered = filtered.filter((check) => {
            const dueDate = new Date(check.dueDate);
            return (
              dueDate >= startOfDay &&
              dueDate < new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000)
            );
          });
          break;
        case "week":
          const endOfWeek = new Date(
            startOfDay.getTime() + 7 * 24 * 60 * 60 * 1000
          );
          filtered = filtered.filter((check) => {
            const dueDate = new Date(check.dueDate);
            return dueDate >= startOfDay && dueDate < endOfWeek;
          });
          break;
        case "month":
          const endOfMonth = new Date(
            today.getFullYear(),
            today.getMonth() + 1,
            0
          );
          filtered = filtered.filter((check) => {
            const dueDate = new Date(check.dueDate);
            return dueDate >= startOfDay && dueDate <= endOfMonth;
          });
          break;
        case "range":
          if (filters.dateFrom) {
            filtered = filtered.filter(
              (check) => new Date(check.dueDate) >= new Date(filters.dateFrom)
            );
          }
          if (filters.dateTo) {
            filtered = filtered.filter(
              (check) => new Date(check.dueDate) <= new Date(filters.dateTo)
            );
          }
          break;
      }
    }

    // Apply sorting — every column header is sortable, so normalise per
    // field kind: amounts numerically, dates by their raw ISO value
    // (YYYY-MM-DD sorts chronologically), everything else as a string.
    const numericSortFields = ["amount"];
    const dateSortFields = ["dueDate", "createdAt", "autoPaidAt"];
    filtered.sort((a, b) => {
      let aValue: any = a[sortBy.field as keyof PersonalCheck];
      let bValue: any = b[sortBy.field as keyof PersonalCheck];

      if (numericSortFields.includes(sortBy.field)) {
        aValue = Number(aValue) || 0;
        bValue = Number(bValue) || 0;
      } else if (dateSortFields.includes(sortBy.field)) {
        aValue = aValue ?? "";
        bValue = bValue ?? "";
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

    setFilteredChecks(filtered);

    // Reset to first page when filters change
    setCurrentPage(1);
  };

  const handleAddCheck = async () => {
    if (addingCheck) return;
    setAddingCheck(true);
    try {
      // Series mode: create every check in ONE atomic batch
      if (seriesEnabled && seriesEntries.length >= 2) {
        // Name the rows. "complete every cheque" on a 58-row series is a
        // refusal with no way to act on it.
        const incomplete = incompleteSeriesRows(seriesEntries);
        if (incomplete.length > 0) {
          alert(
            `أكمل رقم وتاريخ الشيك في ${
              incomplete.length === 1 ? "السطر" : "الأسطر"
            }: ${incomplete.join("، ")}`
          );
          return;
        }
        const duplicates = duplicateSeriesNumbers(seriesEntries);
        if (duplicates.length > 0) {
          alert(
            `رقم الشيك مكرر داخل السلسلة: ${duplicates.join(
              "، "
            )}\nغيّر الأرقام المكررة قبل الحفظ.`
          );
          return;
        }
        const entries = seriesEntries;
        const batch = writeBatch(db);
        const nowIso = new Date().toISOString();

        entries.forEach((entry) => {
          const checkRef = doc(collection(db, "personalChecks"));
          batch.set(checkRef, {
            ...checkForm,
            checkNumber: entry.checkNumber,
            dueDate: entry.dueDate,
            amount: entry.amount,
            status: "pending" as PersonalCheck["status"],
            createdAt: nowIso,
          });
        });

        await batch.commit();

        setCheckForm({
          payee: "",
          checkNumber: "",
          bank: "",
          amount: 0,
          currency: checkForm.currency,
          dueDate: new Date().toISOString().split("T")[0],
          notes: "",
        });
        setSeriesEnabled(false);
        setAddSuccessCount(entries.length);
        setAddSuccess(true);
        focusFirstField();
        setTimeout(() => setAddSuccess(false), 2500);
        return;
      }

      const newCheck = {
        ...checkForm,
        status: "pending" as PersonalCheck["status"],
        createdAt: new Date().toISOString(),
      };

      await addDoc(collection(db, "personalChecks"), newCheck);
      // Stay open for the next entry: reset the form, confirm inline,
      // and put the cursor back in the first field.
      setCheckForm({
        payee: "",
        checkNumber: "",
        bank: "",
        amount: 0,
        currency: checkForm.currency,
        dueDate: new Date().toISOString().split("T")[0],
        notes: "",
      });
      setAddSuccessCount(1);
      setAddSuccess(true);
      focusFirstField();
      setTimeout(() => setAddSuccess(false), 2500);
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error adding check:", error);
    } finally {
      setAddingCheck(false);
    }
  };

  const handleEditCheck = async () => {
    if (!selectedCheck) return;

    try {
      const updatedCheck = {
        ...checkForm,
      };

      await updateDoc(
        doc(db, "personalChecks", selectedCheck.id),
        updatedCheck
      );
      setShowEditModal(false);
      setSelectedCheck(null);
      setCheckForm({
        payee: "",
        checkNumber: "",
        bank: "",
        amount: 0,
        currency: checkForm.currency,
        dueDate: new Date().toISOString().split("T")[0],
        notes: "",
      });
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error updating check:", error);
    }
  };

  const handleDeleteCheck = async () => {
    if (!selectedCheck) return;

    try {
      await deleteDoc(doc(db, "personalChecks", selectedCheck.id));
      setShowDeleteModal(false);
      setSelectedCheck(null);
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error deleting check:", error);
    }
  };

  const handleStatusUpdate = async (
    checkId: string,
    newStatus: PersonalCheck["status"]
  ) => {
    try {
      await updateDoc(doc(db, "personalChecks", checkId), {
        status: newStatus,
      });
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error updating check status:", error);
    }
  };

  const openEditModal = (check: PersonalCheck) => {
    setSelectedCheck(check);
    setCheckForm({
      payee: check.payee,
      checkNumber: check.checkNumber,
      bank: check.bank,
      amount: check.amount,
      currency: check.currency,
      dueDate: check.dueDate,
      notes: check.notes || "",
    });
    setShowEditModal(true);
  };

  const openDeleteModal = (check: PersonalCheck) => {
    setSelectedCheck(check);
    setShowDeleteModal(true);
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

  const getStatusIcon = (status: string) => {
    switch (status) {
      case "paid":
        return <CheckCircle className="status-icon" />;
      case "pending":
        return <Clock className="status-icon" />;
      case "returned":
        return <XCircle className="status-icon" />;
      case "overdue":
        return <AlertCircle className="status-icon" />;
      default:
        return <Clock className="status-icon" />;
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case "paid":
        return "مدفوع";
      case "pending":
        return "في الانتظار";
      case "returned":
        return "مرتجع";
      case "overdue":
        return "متأخر";
      case "undefined":
        return "غير محدد";
      default:
        return "غير محدد";
    }
  };

  const getStatusClass = (status: string) => {
    switch (status) {
      case "paid":
        return "paid";
      case "pending":
        return "pending";
      case "returned":
        return "returned";
      case "overdue":
        return "overdue";
      case "undefined":
        return "undefined";
      default:
        return "undefined";
    }
  };

  // Cheque stamp tone — mirrors the colour family the status pill uses
  // (olive = paid, brick = returned/overdue, ochre = waiting, grey = undefined).
  const getStampTone = (status: string) => {
    const cls = getStatusClass(status);
    if (cls === "paid") return "pch-ok";
    if (cls === "returned" || cls === "overdue") return "pch-bad";
    if (cls === "undefined") return "pch-mute";
    return "pch-warn";
  };

  const printPersonalChecks = () => {
    try {
      const printWindow = window.open("", "_blank");
      if (printWindow) {
        printWindow.document.write(`
          <!DOCTYPE html>
          <html dir="rtl" lang="ar">
          <head>
            <meta charset="UTF-8">
            <title>الشيكات الشخصية</title>
            <style>
              body { font-family: Arial, sans-serif; margin: 20px; direction: rtl; }
              .header { text-align: center; margin-bottom: 30px; }
              table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
              th, td { border: 1px solid #d8cdbb; padding: 8px; text-align: right; }
              th { background-color: #f0eae0; font-weight: bold; }
              .status-pending { color: #a9741f; }
              .status-paid { color: #4a7c59; }
              .status-returned { color: #b23b2e; }
              .status-overdue { color: #b23b2e; }
              .status-undefined { color: #6f6459; }
              .summary { margin-top: 20px; font-weight: bold; }
              @media print { body { margin: 0; } }
            </style>
          </head>
          <body>
            <div class="header">
              <h1>الشيكات الشخصية</h1>
              <p>تاريخ الطباعة: ${new Date().toLocaleDateString("en-GB")}</p>
            </div>
            <table>
              <thead>
                <tr>
                  <th>المستفيد</th>
                  <th>رقم الشيك</th>
                  <th>البنك</th>
                  <th>المبلغ</th>
                  <th>العملة</th>
                  <th>تاريخ الاستحقاق</th>
                  <th>الحالة</th>
                  <th>ملاحظات</th>
                </tr>
              </thead>
              <tbody>
                ${filteredChecks
                  .map(
                    (check) => `
                  <tr>
                    <td>${check.payee}</td>
                    <td>${check.checkNumber}</td>
                    <td>${check.bank}</td>
                    <td>${check.amount.toLocaleString("en-IL")}</td>
                    <td>${currencySymbol(check.currency).trim()}</td>
                    <td>${new Date(check.dueDate).toLocaleDateString("en-GB")}</td>
                    <td class="status-${check.status}">${getStatusText(
                      check.status
                    )}</td>
                    <td>${check.notes || "-"}</td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
            <div class="summary">
              <p><strong>إجمالي الشيكات:</strong> ${filteredChecks.length}</p>
              ${sumByCurrency(filteredChecks)
                .map(
                  ({ currency, total }) =>
                    `<p><strong>إجمالي المبالغ (${currency}):</strong> ${formatMoney(
                      total,
                      currency
                    )}</p>`
                )
                .join("")}
            </div>
          </body>
          </html>
        `);
        printWindow.document.close();
        printWindow.print();
      }
    } catch (error) {
      console.error("Error printing personal checks:", error);
      alert("حدث خطأ أثناء الطباعة");
    }
  };

  const formatCurrency = (amount: number, currency?: unknown) =>
    formatMoney(amount, currency);

  /** "- 12 شيك (دولار)" per currency actually present in the file. */
  const describeImportCounts = (rows: PersonalCheck[]) =>
    sumByCurrency(rows)
      .map(
        ({ currency }) =>
          `- ${
            rows.filter((r) => r.currency === currency).length
          } شيك (${currency})`
      )
      .join("\n");

  /** CSV currency cell → a known currency; anything unrecognised is shekel. */
  const pickImportCurrency = (cell: string | undefined): Currency => {
    const text = (cell || "").trim();
    if (text.includes("دولار")) return "دولار";
    if (text.includes("دينار")) return "دينار أردني";
    return DEFAULT_CURRENCY;
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-GB");
  };

  const isOverdue = (dueDate: string) => {
    return new Date(dueDate) < new Date();
  };

  // Pagination calculations
  const totalPages = Math.ceil(filteredChecks.length / checksPerPage);
  const startIndex = (currentPage - 1) * checksPerPage;
  const endIndex = startIndex + checksPerPage;
  const currentChecks = filteredChecks.slice(startIndex, endIndex);

  const goToPage = (page: number) => {
    setCurrentPage(page);
  };

  const goToNextPage = () => {
    if (currentPage < totalPages) {
      setCurrentPage(currentPage + 1);
    }
  };

  const goToPreviousPage = () => {
    if (currentPage > 1) {
      setCurrentPage(currentPage - 1);
    }
  };

  const goToFirstPage = () => {
    setCurrentPage(1);
  };

  const goToLastPage = () => {
    setCurrentPage(totalPages);
  };

  // Import functions
  const parseCheckData = (text: string): PersonalCheck[] => {
    const checks: PersonalCheck[] = [];
    const lines = text.split("\n");

    for (const line of lines) {
      // Skip empty lines
      if (!line.trim()) {
        continue;
      }

      // Parse check data line - handle tab-separated values
      const parts = line.split("\t");

      // Handle both formats:
      // Format 1 (9 columns): status | notes | payee | bank | date | currency | amountInWords | amount | checkNumber
      // Format 2 (7 columns): checkNumber | payee | bank | date | currency | amount | checkNumber (duplicate)

      if (parts.length >= 7) {
        let payee, bank, date, currency, amount, checkNumber, status, notes;

        if (parts.length >= 9) {
          // Format 1: status | notes | payee | bank | date | currency | amountInWords | amount | checkNumber
          [status, notes, payee, bank, date, currency, , amount, checkNumber] =
            parts;
        } else {
          // Format 2: checkNumber | payee | bank | date | currency | amount | checkNumber (duplicate)
          [checkNumber, payee, bank, date, currency, amount] = parts;
          status = ""; // No status in this format
          notes = ""; // No notes in this format
        }

        // Only process if we have the essential fields
        if (
          payee &&
          bank &&
          date &&
          amount &&
          checkNumber &&
          payee.trim() &&
          bank.trim() &&
          date.trim() &&
          amount.trim() &&
          checkNumber.trim()
        ) {
          // Handle date format variations (DD/M/YYYY or DD/MM/YYYY)
          let formattedDate = "";
          try {
            const dateParts = date.trim().split("/");
            if (dateParts.length === 3) {
              const [day, month, year] = dateParts;
              // Ensure month and day are padded with zeros
              const paddedMonth = month.padStart(2, "0");
              const paddedDay = day.padStart(2, "0");
              formattedDate = `${year}-${paddedMonth}-${paddedDay}`;
            }
          } catch (error) {
            console.warn(`Invalid date format: ${date}`);
            continue; // Skip this line if date parsing fails
          }

          if (!formattedDate) continue; // Skip if date parsing failed

          // Determine status
          let checkStatus: PersonalCheck["status"] = "pending";
          if (status && status.trim().includes("تم الصرف")) {
            checkStatus = "paid";
          } else if (!status || !status.trim()) {
            checkStatus = "undefined";
          }

          // Parse amount safely
          const parsedAmount = parseFloat(amount.trim());
          if (isNaN(parsedAmount) || parsedAmount <= 0) {
            console.warn(`Invalid amount: ${amount}`);
            continue; // Skip if amount is invalid
          }

          const check: PersonalCheck = {
            id: "", // Will be set when adding to database
            payee: payee.trim(),
            checkNumber: checkNumber.trim(),
            bank: bank.trim(),
            amount: parsedAmount,
            currency: pickImportCurrency(currency),
            dueDate: formattedDate,
            status: checkStatus,
            notes: notes && notes.trim() ? notes.trim() : "",
            createdAt: formattedDate,
          };

          checks.push(check);
        }
      }
    }

    return checks;
  };

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file && file.type === "text/plain") {
      setImportFile(file);
    } else {
      alert("يرجى اختيار ملف نصي (.txt)");
    }
  };

  const handleImportChecks = async () => {
    if (!importFile) return;

    try {
      setImporting(true);
      setImportProgress(0);

      const text = await importFile.text();
      console.log("File content preview:", text.substring(0, 500));

      const checksToImport = parseCheckData(text);
      console.log("Parsed checks:", checksToImport);

      if (checksToImport.length === 0) {
        alert(
          "لم يتم العثور على بيانات صحيحة في الملف. يرجى التأكد من تنسيق الملف."
        );
        return;
      }

      // Confirm import
      const confirmed = window.confirm(
        `هل أنت متأكد من استيراد ${
          checksToImport.length
        } شيك؟\n\nسيتم استيراد:\n${describeImportCounts(
          checksToImport
        )}`
      );

      if (!confirmed) return;

      // Import checks one by one
      for (let i = 0; i < checksToImport.length; i++) {
        const check = checksToImport[i];
        await addDoc(collection(db, "personalChecks"), check);
        setImportProgress(((i + 1) / checksToImport.length) * 100);
      }

      alert(
        `تم استيراد ${checksToImport.length} شيك بنجاح!\n\n${describeImportCounts(checksToImport)}`
      );
      setShowImportModal(false);
      setImportFile(null);
      setImportProgress(0);
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error importing checks:", error);
      alert("حدث خطأ أثناء الاستيراد");
    } finally {
      setImporting(false);
    }
  };

  if (loading) {
    return (
      <div className="personal-checks-container">
        <div className="loading-spinner">
          <div className="spinner"></div>
          <p>جاري تحميل الشيكات الشخصية...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="personal-checks-container">
      {/* Header */}
      <div className="personal-checks-header">
        <div className="header-content">
          <h1>الشيكات الشخصية</h1>
          <p>إدارة الشيكات المقدمة للموردين</p>
        </div>
        <div className="header-actions">
          <button
            className="import-btn"
            onClick={() => setShowImportModal(true)}
          >
            <Upload className="btn-icon" />
            استيراد
          </button>
          <button className="print-btn" onClick={printPersonalChecks}>
            <Printer className="btn-icon" />
            طباعة
          </button>
          <button
            className="add-check-btn"
            onClick={() => setShowAddModal(true)}
          >
            <Plus className="btn-icon" />
            إضافة شيك شخصي جديد
          </button>
        </div>
      </div>

      {/* Search and Filters */}
      <FiltersBar
        onClear={() => {
          setSearchTerm("");
          setFilters({
            status: "all",
            dueDateFilter: "all",
            dateFrom: "",
            dateTo: "",
          });
        }}
      >
        <SearchField value={searchTerm} onChange={setSearchTerm} />
        <SelectField
          label="الحالة"
          value={filters.status}
          onChange={(value) => setFilters({ ...filters, status: value })}
          options={[
            { value: "all", label: "جميع الحالات" },
            { value: "pending", label: "في الانتظار" },
            { value: "paid", label: "مدفوع" },
            { value: "returned", label: "مرتجع" },
            { value: "overdue", label: "متأخر" },
            { value: "undefined", label: "غير محدد" },
          ]}
        />
        <SelectField
          label="تاريخ الاستحقاق"
          value={filters.dueDateFilter}
          onChange={(value) => setFilters({ ...filters, dueDateFilter: value })}
          options={[
            { value: "all", label: "جميع التواريخ" },
            { value: "today", label: "اليوم" },
            { value: "week", label: "هذا الأسبوع" },
            { value: "month", label: "هذا الشهر" },
            { value: "range", label: "نطاق مخصص" },
          ]}
        />
        {filters.dueDateFilter === "range" && (
          <>
            <DateField
              label="من تاريخ"
              value={filters.dateFrom}
              onChange={(value) => setFilters({ ...filters, dateFrom: value })}
            />
            <DateField
              label="إلى تاريخ"
              value={filters.dateTo}
              onChange={(value) => setFilters({ ...filters, dateTo: value })}
            />
          </>
        )}
        <SortControl
          value={sortBy.field}
          onChange={(field) => setSortBy((prev) => ({ ...prev, field }))}
          options={[
            { value: "payee", label: "المستفيد" },
            { value: "checkNumber", label: "رقم الشيك" },
            { value: "bank", label: "البنك" },
            { value: "amount", label: "المبلغ" },
            { value: "currency", label: "العملة" },
            { value: "dueDate", label: "تاريخ الاستحقاق" },
            { value: "status", label: "الحالة" },
            { value: "notes", label: "ملاحظات" },
          ]}
          order={sortBy.order}
          onToggleOrder={() =>
            setSortBy((prev) => ({
              ...prev,
              order: prev.order === "asc" ? "desc" : "asc",
            }))
          }
        />
      </FiltersBar>

      {/* Personal checks — cheque cards */}
      {currentChecks.length === 0 ? (
        <div className="pch-empty">
          <CreditCard size={34} color="#D8CDBB" />
          <p>لا توجد شيكات شخصية مطابقة</p>
        </div>
      ) : (
        <div className="pch-grid">
          {currentChecks.map((check) => (
            <article
              key={check.id}
              className={`pch-cheque ${
                isOverdue(check.dueDate) ? "pch-overdue" : ""
              }`}
            >
              <div className="pch-cheque-top">
                <span className="pch-bank">
                  <Landmark size={15} />
                  <span className="pch-bank-name">{check.bank || "-"}</span>
                </span>
                <span className="pch-chqnum">#{check.checkNumber}</span>
              </div>

              <div className="pch-payline">
                لأمر: <b>{check.payee}</b>
              </div>

              <div className="pch-cheque-mid">
                <div className="pch-amountbox">
                  {formatCurrency(check.amount, check.currency)}
                </div>
                <div className="pch-due">
                  <span>تاريخ الاستحقاق</span>
                  <b>{formatDate(check.dueDate)}</b>
                </div>
                <div className={`pch-stamp ${getStampTone(check.status)}`}>
                  {getStatusText(check.status)}
                </div>
              </div>

              {check.notes && <div className="pch-note">{check.notes}</div>}

              <div className="pch-cheque-foot">
                <span className="pch-meta">
                  العملة:{" "}
                  <b>{currencySymbol(check.currency).trim()}</b>
                </span>
                <div className="pch-actions">
                  <div className="status-update-dropdown">
                    <select
                      value={check.status}
                      onChange={(e) =>
                        handleStatusUpdate(
                          check.id,
                          e.target.value as PersonalCheck["status"]
                        )
                      }
                      className="status-select"
                    >
                      <option value="pending">في الانتظار</option>
                      <option value="paid">مدفوع</option>
                      <option value="returned">مرتجع</option>
                      <option value="undefined">غير محدد</option>
                    </select>
                  </div>
                  <button
                    className="action-btn edit"
                    onClick={() => openEditModal(check)}
                    title="تعديل"
                  >
                    <Edit />
                  </button>
                  <button
                    className="action-btn delete"
                    onClick={() => openDeleteModal(check)}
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

      {/* Pagination */}
      {filteredChecks.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalItems={filteredChecks.length}
          itemsPerPage={checksPerPage}
          onPageChange={goToPage}
          onItemsPerPageChange={(size) => {
            setChecksPerPage(size);
            setCurrentPage(1); // Reset to first page when changing page size
          }}
          itemLabel="شيك"
          pageSizeOptions={[10, 20, 50, 100]}
        />
      )}
      {/* Add Check Modal */}
      {showAddModal && (
        <div className="modal-overlay">
          <div className="modal" ref={addModalRef}>
            <div className="modal-header">
              <h3>إضافة شيك شخصي جديد</h3>
              <button
                className="close-btn"
                onClick={() => setShowAddModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              {addSuccess && (
                <div className="modal-success-banner">
                  <CheckCircle />
                  {addSuccessCount > 1
                    ? `تمت إضافة ${addSuccessCount} شيكات بنجاح`
                    : "تمت الإضافة بنجاح"}
                </div>
              )}
              <div className="form-group">
                <label>المستفيد *</label>
                <input
                  type="text"
                  value={checkForm.payee}
                  onChange={(e) =>
                    setCheckForm({ ...checkForm, payee: e.target.value })
                  }
                  placeholder="أدخل اسم المستفيد"
                  className="form-input"
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>رقم الشيك *</label>
                  <input
                    type="text"
                    value={checkForm.checkNumber}
                    onChange={(e) =>
                      setCheckForm({
                        ...checkForm,
                        checkNumber: e.target.value,
                      })
                    }
                    placeholder="أدخل رقم الشيك"
                    className="form-input"
                  />
                </div>
                <div className="form-group">
                  <label>البنك *</label>
                  <input
                    type="text"
                    value={checkForm.bank}
                    onChange={(e) =>
                      setCheckForm({ ...checkForm, bank: e.target.value })
                    }
                    placeholder="أدخل اسم البنك"
                    className="form-input"
                  />
                </div>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>المبلغ *</label>
                  <input
                    type="number"
                    value={checkForm.amount}
                    onChange={(e) =>
                      setCheckForm({
                        ...checkForm,
                        amount: parseFloat(e.target.value),
                      })
                    }
                    min="0"
                    step="0.01"
                    placeholder="أدخل المبلغ"
                    className="form-input"
                  />
                </div>
                <div className="form-group">
                  <label>العملة *</label>
                  <select
                    value={checkForm.currency}
                    onChange={(e) =>
                      setCheckForm({
                        ...checkForm,
                        currency: e.target.value as Currency,
                      })
                    }
                    className="form-input"
                  >
                    {personalCheckCurrencies.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>تاريخ الاستحقاق *</label>
                  <input
                    type="date"
                    value={checkForm.dueDate}
                    onChange={(e) =>
                      setCheckForm({ ...checkForm, dueDate: e.target.value })
                    }
                    className="form-input"
                  />
                </div>
              </div>

              <div className="series-panel">
                <label className="series-toggle">
                  <input
                    type="checkbox"
                    checked={seriesEnabled}
                    onChange={(e) => setSeriesEnabled(e.target.checked)}
                  />
                  <span>
                    إضافة سلسلة شيكات (نفس البيانات بأرقام وتواريخ متتالية)
                  </span>
                </label>
                {seriesEnabled && (
                  <>
                    <div className="series-fields">
                      <div className="form-group">
                        <label>عدد الشيكات</label>
                        <input
                          type="number"
                          min={2}
                          max={60}
                          className="form-input"
                          value={seriesCount}
                          onChange={(e) =>
                            setSeriesCount(
                              Math.max(
                                2,
                                Math.min(60, parseInt(e.target.value) || 2)
                              )
                            )
                          }
                        />
                      </div>
                      <div className="form-group">
                        <label>الفترة بين الشيكات</label>
                        <select
                          className="form-input"
                          value={seriesInterval}
                          onChange={(e) =>
                            setSeriesInterval(e.target.value as SeriesInterval)
                          }
                        >
                          <option value="month">شهر</option>
                          <option value="two-weeks">أسبوعان</option>
                          <option value="week">أسبوع</option>
                        </select>
                      </div>
                    </div>
                    {checkForm.checkNumber &&
                      !/\d/.test(checkForm.checkNumber) && (
                        <p className="series-warning">
                          رقم الشيك يجب أن يحتوي على أرقام حتى يتم توليد أرقام
                          السلسلة تلقائياً
                        </p>
                      )}
                    {seriesEntries.length > 0 && (
                      <div className="series-preview">
                        <div className="series-preview-row series-preview-head">
                          <span className="series-preview-index">#</span>
                          <span className="series-preview-number">
                            رقم الشيك
                          </span>
                          <span className="series-preview-date">التاريخ</span>
                          <span className="series-preview-amount">المبلغ</span>
                          <span className="series-remove-spacer" />
                        </div>
                        {seriesEntries.map((entry, i) => (
                          <div key={i} className="series-preview-row">
                            <span className="series-preview-index">
                              {i + 1}.
                            </span>
                            <input
                              type="text"
                              className={`series-input series-input-number ${
                                entry.checkNumber ? "" : "series-input-blank"
                              }`}
                              value={entry.checkNumber}
                              onChange={(e) =>
                                updateSeriesEntry(
                                  i,
                                  "checkNumber",
                                  e.target.value
                                )
                              }
                            />
                            <input
                              type="date"
                              className="series-input series-input-date"
                              value={entry.dueDate}
                              onChange={(e) =>
                                updateSeriesEntry(i, "dueDate", e.target.value)
                              }
                            />
                            <input
                              type="number"
                              className="series-input series-input-amount"
                              value={entry.amount}
                              onChange={(e) =>
                                updateSeriesEntry(i, "amount", e.target.value)
                              }
                            />
                            <button
                              type="button"
                              className="series-remove-btn"
                              onClick={() => removeSeriesEntry(i)}
                              title="إزالة هذا الشيك"
                              disabled={seriesEntries.length <= 2}
                            >
                              ×
                            </button>
                          </div>
                        ))}
                        <div className="series-preview-row series-preview-foot">
                          <span>{seriesEntries.length} شيكات</span>
                          <span className="series-total">
                            المجموع:{" "}
                            {formatCurrency(
                              seriesEntries.reduce(
                                (sum, e) => sum + (e.amount || 0),
                                0
                              ),
                              checkForm.currency
                            )}
                          </span>
                        </div>
                        {new Set(seriesEntries.map((e) => e.checkNumber))
                          .size !== seriesEntries.length && (
                          <p className="series-warning">
                            تنبيه: هناك أرقام شيكات مكررة في السلسلة
                          </p>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="form-group">
                <label>ملاحظات</label>
                <textarea
                  value={checkForm.notes}
                  onChange={(e) =>
                    setCheckForm({ ...checkForm, notes: e.target.value })
                  }
                  placeholder="أدخل ملاحظات (اختياري)"
                  className="form-textarea"
                  rows={3}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={() => setShowAddModal(false)}
              >
                إلغاء
              </button>
              <button
                className="btn-primary"
                onClick={handleAddCheck}
                disabled={
                  addingCheck ||
                  !checkForm.payee ||
                  !checkForm.checkNumber ||
                  !checkForm.bank ||
                  checkForm.amount <= 0 ||
                  !checkForm.dueDate
                }
              >
                {addingCheck ? "جاري الحفظ..." : "إضافة الشيك"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Check Modal */}
      {showEditModal && selectedCheck && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <h3>تعديل الشيك الشخصي</h3>
              <button
                className="close-btn"
                onClick={() => setShowEditModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>المستفيد *</label>
                <input
                  type="text"
                  value={checkForm.payee}
                  onChange={(e) =>
                    setCheckForm({ ...checkForm, payee: e.target.value })
                  }
                  placeholder="أدخل اسم المستفيد"
                  className="form-input"
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>رقم الشيك *</label>
                  <input
                    type="text"
                    value={checkForm.checkNumber}
                    onChange={(e) =>
                      setCheckForm({
                        ...checkForm,
                        checkNumber: e.target.value,
                      })
                    }
                    placeholder="أدخل رقم الشيك"
                    className="form-input"
                  />
                </div>
                <div className="form-group">
                  <label>البنك *</label>
                  <input
                    type="text"
                    value={checkForm.bank}
                    onChange={(e) =>
                      setCheckForm({ ...checkForm, bank: e.target.value })
                    }
                    placeholder="أدخل اسم البنك"
                    className="form-input"
                  />
                </div>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>المبلغ *</label>
                  <input
                    type="number"
                    value={checkForm.amount}
                    onChange={(e) =>
                      setCheckForm({
                        ...checkForm,
                        amount: parseFloat(e.target.value),
                      })
                    }
                    min="0"
                    step="0.01"
                    placeholder="أدخل المبلغ"
                    className="form-input"
                  />
                </div>
                <div className="form-group">
                  <label>العملة *</label>
                  <select
                    value={checkForm.currency}
                    onChange={(e) =>
                      setCheckForm({
                        ...checkForm,
                        currency: e.target.value as Currency,
                      })
                    }
                    className="form-input"
                  >
                    {personalCheckCurrencies.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>تاريخ الاستحقاق *</label>
                  <input
                    type="date"
                    value={checkForm.dueDate}
                    onChange={(e) =>
                      setCheckForm({ ...checkForm, dueDate: e.target.value })
                    }
                    className="form-input"
                  />
                </div>
              </div>

              <div className="form-group">
                <label>ملاحظات</label>
                <textarea
                  value={checkForm.notes}
                  onChange={(e) =>
                    setCheckForm({ ...checkForm, notes: e.target.value })
                  }
                  placeholder="أدخل ملاحظات (اختياري)"
                  className="form-textarea"
                  rows={3}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={() => setShowEditModal(false)}
              >
                إلغاء
              </button>
              <button
                className="btn-primary"
                onClick={() => runGuarded(handleEditCheck)}
                disabled={
                  submitting ||
                  !checkForm.payee ||
                  !checkForm.checkNumber ||
                  !checkForm.bank ||
                  checkForm.amount <= 0 ||
                  !checkForm.dueDate
                }
              >
                حفظ التغييرات
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Check Modal */}
      {showDeleteModal && selectedCheck && (
        <div className="modal-overlay">
          <div className="modal delete-modal">
            <div className="modal-header">
              <h3>حذف الشيك الشخصي</h3>
              <button
                className="close-btn"
                onClick={() => setShowDeleteModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <p>
                هل أنت متأكد من حذف الشيك رقم "{selectedCheck.checkNumber}"؟
              </p>
              <p className="warning-text">لا يمكن التراجع عن هذا الإجراء.</p>
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={() => setShowDeleteModal(false)}
              >
                إلغاء
              </button>
              <button className="btn-danger" onClick={handleDeleteCheck}>
                <Trash2 className="btn-icon" />
                حذف الشيك
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Checks Modal */}
      {showImportModal && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <h3>استيراد الشيكات الشخصية</h3>
              <button
                className="close-btn"
                onClick={() => setShowImportModal(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="import-instructions">
                <h4>تعليمات الاستيراد:</h4>
                <ul>
                  <li>يجب أن يكون الملف بصيغة نصية (.txt)</li>
                  <li>
                    يدعم النظام تنسيقين للبيانات (مفصولة بعلامات التبويب):
                  </li>
                  <li>
                    <strong>التنسيق الأول (9 أعمدة):</strong>
                    <br />
                    الحالة | ملاحظات | المستلم | المصرف | التاريخ | العملة |
                    قيمة الشيك بالحروف | قيمة الشيك | رقم الشيك
                  </li>
                  <li>
                    <strong>التنسيق الثاني (7 أعمدة):</strong>
                    <br />
                    رقم الشيك | المستلم | المصرف | التاريخ | العملة | قيمة الشيك
                    | رقم الشيك
                  </li>
                  <li>التاريخ يمكن أن يكون بصيغة DD/M/YYYY أو DD/MM/YYYY</li>
                  <li>العملة: "شيقل جديد" أو "دولار" أو "دينار أردني"</li>
                  <li>الحالة: "تم الصرف" = مدفوع، فارغ = غير محدد</li>
                </ul>
                <div className="format-example">
                  <p>
                    <strong>أمثلة على التنسيقات:</strong>
                  </p>
                  <div style={{ marginBottom: "1rem" }}>
                    <p>
                      <strong>التنسيق الأول:</strong>
                    </p>
                    <code>
                      تم الصرف النبالي للباطون الصفا 25/8/2022 شيقل جديد عشرة
                      الاف شيقل 10000 30000021
                    </code>
                  </div>
                  <div>
                    <p>
                      <strong>التنسيق الثاني:</strong>
                    </p>
                    <code>
                      20300661 رضا علي محمد لدادوة الاسلامي الفلسطيني 5/7/2027
                      دولار 1000 20300661
                    </code>
                  </div>
                </div>
              </div>

              <div className="form-group">
                <label>اختر ملف النص:</label>
                <input
                  type="file"
                  accept=".txt"
                  onChange={handleFileUpload}
                  className="form-input"
                />
              </div>

              {importFile && (
                <div className="file-info">
                  <p>
                    <strong>الملف المختار:</strong> {importFile.name}
                  </p>
                  <p>
                    <strong>الحجم:</strong>{" "}
                    {(importFile.size / 1024).toFixed(2)} KB
                  </p>
                </div>
              )}

              {importing && (
                <div className="import-progress">
                  <div className="progress-bar">
                    <div
                      className="progress-fill"
                      style={{ width: `${importProgress}%` }}
                    ></div>
                  </div>
                  <p>جاري الاستيراد... {Math.round(importProgress)}%</p>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={() => setShowImportModal(false)}
              >
                إلغاء
              </button>
              <button
                className="btn-primary"
                onClick={handleImportChecks}
                disabled={!importFile || importing}
              >
                {importing ? "جاري الاستيراد..." : "بدء الاستيراد"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
