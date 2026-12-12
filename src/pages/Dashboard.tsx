import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  DollarSign,
  CreditCard,
  FileText,
  TrendingUp,
  Calendar,
  Filter,
  Plus,
  Eye,
  Edit,
  CheckCircle,
  Clock,
  AlertCircle,
  Users,
  Package,
  Receipt,
  Banknote,
  CalendarDays,
  X,
  Check,
} from "lucide-react";
import {
  collection,
  orderBy,
  Timestamp,
  updateDoc,
  doc,
  DocumentData,
  QuerySnapshot,
} from "firebase/firestore";
import { db } from "../config/firebase";
import { subscribeAll } from "../utils/live";
import {
  Currency,
  DEFAULT_CURRENCY,
  formatMoney,
  isShekel,
  normalizeCurrency,
  orderItemsTotalIn,
} from "../utils/currency";
import "./Dashboard.css";

interface Customer {
  id: string;
  name: string;
  phone: string;
  notes?: string;
}

interface Order {
  id: string;
  customerId: string;
  customerName: string;
  title: string;
  date: string;
  status: string;
  total: number;
  items: any[];
  notes?: string;
}

interface Payment {
  id: string;
  customerId: string;
  customerName: string;
  date: string;
  type: "cash" | "check";
  amount: number;
  currency?: Currency;
  notes?: string;
  checkId?: string;
}

interface CustomerCheck {
  id: string;
  customerId: string;
  customerName: string;
  checkNumber: string;
  bank: string;
  amount: number;
  currency?: Currency;
  dueDate: string;
  status: string;
  notes?: string;
}

interface PersonalCheck {
  id: string;
  payee: string;
  checkNumber: string;
  bank: string;
  amount: number;
  currency?: Currency;
  dueDate: string;
  status: string;
  notes?: string;
}

interface Check {
  id: string;
  customerPayee: string;
  checkNumber: string;
  amount: number;
  currency?: Currency;
  dueDate: string;
  status: "pending" | "cleared" | "overdue" | "cancelled";
  type: "customer" | "personal";
  originalId: string;
  originalType: "customerCheck" | "personalCheck";
}

interface Task {
  id: string;
  name: string;
  description: string;
  date: string;
  notes?: string;
  completed: boolean;
  createdAt: string;
}

export function Dashboard() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [selectedFilter, setSelectedFilter] = useState("today");
  const [showFilters, setShowFilters] = useState(false);
  const [customDateRange, setCustomDateRange] = useState({
    from: new Date().toISOString().split("T")[0],
    to: new Date().toISOString().split("T")[0],
  });

  // Real data from Firebase
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderItems, setOrderItems] = useState<{ [orderId: string]: any[] }>(
    {}
  );
  const [payments, setPayments] = useState<Payment[]>([]);
  const [customerChecks, setCustomerChecks] = useState<CustomerCheck[]>([]);
  const [personalChecks, setPersonalChecks] = useState<PersonalCheck[]>([]);
  const [upcomingChecks, setUpcomingChecks] = useState<Check[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filteredTasks, setFilteredTasks] = useState<Task[]>([]);

  // Calculated summary data
  const [summaryData, setSummaryData] = useState({
    totalReceivables: 0,
    totalPayables: 0,
    checksDueThisWeek: 0,
    totalSalesThisMonth: 0,
  });

  useEffect(() => {
    setLoading(true);
    // Live subscription: instant paint from the persistent cache, then
    // the server, then every later change (own writes appear at once).
    const unsubscribe = subscribeAll(
      [
        collection(db, "customers"),
        collection(db, "orders"),
        collection(db, "orderItems"),
        collection(db, "payments"),
        collection(db, "customerChecks"),
        collection(db, "personalChecks"),
        collection(db, "tasks"),
      ],
      applySnapshots,
      () => setLoading(false),
      (error) => console.error("Error fetching dashboard data:", error)
    );
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (
      customers.length > 0 ||
      orders.length > 0 ||
      payments.length > 0 ||
      customerChecks.length > 0 ||
      personalChecks.length > 0 ||
      tasks.length > 0
    ) {
      calculateSummaryData();
      generateUpcomingChecks();
      filterTasks();
    }
  }, [
    customers,
    orders,
    orderItems,
    payments,
    customerChecks,
    personalChecks,
    tasks,
    selectedFilter,
    customDateRange,
  ]);

  // Close filters when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Element;
      if (showFilters && !target.closest(".dashboard-filters")) {
        setShowFilters(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showFilters]);

  const applySnapshots = (snapshots: Array<QuerySnapshot<DocumentData>>) => {
    const [
      customersSnapshot,
      ordersSnapshot,
      orderItemsSnapshot,
      paymentsSnapshot,
      customerChecksSnapshot,
      personalChecksSnapshot,
      tasksSnapshot,
    ] = snapshots;

    const customersData: Customer[] = [];
    customersSnapshot.forEach((doc) => {
      const data = doc.data();
      customersData.push({
        id: doc.id,
        name: data.name,
        phone: data.phone,
        notes: data.notes,
      });
    });
    setCustomers(customersData);

    const ordersData: Order[] = [];
    ordersSnapshot.forEach((doc) => {
      const data = doc.data();
      ordersData.push({
        id: doc.id,
        customerId: data.customerId,
        customerName: data.customerName,
        title: data.title,
        date: data.date,
        status: data.status,
        total: data.total,
        items: data.items || [],
        notes: data.notes,
      });
    });
    setOrders(ordersData);

    // Group all order items by orderId in memory
    // (replaces the per-order query loop — one read instead of N)
    const orderItemsData: { [orderId: string]: any[] } = {};
    orderItemsSnapshot.forEach((doc) => {
      const item = { id: doc.id, ...doc.data() } as any;
      if (!orderItemsData[item.orderId]) {
        orderItemsData[item.orderId] = [];
      }
      orderItemsData[item.orderId].push(item);
    });
    setOrderItems(orderItemsData);

    const paymentsData: Payment[] = [];
    paymentsSnapshot.forEach((doc) => {
      const data = doc.data();
      paymentsData.push({
        id: doc.id,
        customerId: data.customerId,
        customerName: data.customerName,
        date: data.date,
        type: data.type,
        amount: data.amount,
        currency: normalizeCurrency(data.currency),
        notes: data.notes,
        checkId: data.checkId,
      });
    });
    setPayments(paymentsData);

    const customerChecksData: CustomerCheck[] = [];
    customerChecksSnapshot.forEach((doc) => {
      const data = doc.data();
      customerChecksData.push({
        id: doc.id,
        customerId: data.customerId,
        customerName: data.customerName,
        checkNumber: data.checkNumber,
        bank: data.bank,
        amount: data.amount,
        currency: normalizeCurrency(data.currency),
        dueDate: data.dueDate,
        status: data.status,
        notes: data.notes,
      });
    });
    setCustomerChecks(customerChecksData);

    const personalChecksData: PersonalCheck[] = [];
    personalChecksSnapshot.forEach((doc) => {
      const data = doc.data();
      personalChecksData.push({
        id: doc.id,
        payee: data.payee,
        checkNumber: data.checkNumber,
        bank: data.bank,
        amount: data.amount,
        currency: normalizeCurrency(data.currency),
        dueDate: data.dueDate,
        status: data.status,
        notes: data.notes,
      });
    });
    setPersonalChecks(personalChecksData);

    const tasksData: Task[] = [];
    tasksSnapshot.forEach((doc) => {
      const data = doc.data();
      tasksData.push({
        id: doc.id,
        name: data.name,
        description: data.description,
        date: data.date,
        notes: data.notes || "",
        completed: data.completed || false,
        createdAt: data.createdAt,
      });
    });
    setTasks(tasksData);
  };

  // Helper functions to calculate order totals from order items
  // The dashboard's headline figures are shekel figures, so this is the
  // shekel part of an order. Lines in other currencies are excluded from
  // these cards rather than added in at face value.
  const calculateOrderTotal = (orderId: string) =>
    orderItemsTotalIn(orderItems[orderId] || [], DEFAULT_CURRENCY);

  const calculateSummaryData = () => {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);

    // Calculate total receivables (orders + pending customer checks - payments)
    const totalOrders = orders.reduce(
      (sum, order) => sum + calculateOrderTotal(order.id),
      0
    );
    // Receivables and payables are shekel figures. Cheques in another
    // currency are counted in the "due this week" count below, but their
    // amounts are never added to a shekel total.
    const totalPendingCustomerChecks = customerChecks
      .filter((check) => check.status === "pending" && isShekel(check.currency))
      .reduce((sum, check) => sum + check.amount, 0);
    const totalPaymentsReceived = payments
      .filter((payment) => isShekel(payment.currency))
      .reduce((sum, payment) => sum + payment.amount, 0);
    const totalReceivables =
      totalOrders + totalPendingCustomerChecks - totalPaymentsReceived;

    // Calculate total payables (pending personal checks)
    const totalPendingPersonalChecks = personalChecks
      .filter((check) => check.status === "pending" && isShekel(check.currency))
      .reduce((sum, check) => sum + check.amount, 0);

    // Calculate checks due this week
    const endOfWeek = new Date(now);
    endOfWeek.setDate(now.getDate() + 7);
    const checksDueThisWeek = [...customerChecks, ...personalChecks].filter(
      (check) => {
        const dueDate = new Date(check.dueDate);
        return (
          dueDate >= now && dueDate <= endOfWeek && check.status === "pending"
        );
      }
    ).length;

    // Calculate total sales this month
    const totalSalesThisMonth = orders
      .filter((order) => {
        const orderDate = new Date(order.date);
        return orderDate >= startOfMonth && orderDate <= endOfMonth;
      })
      .reduce((sum, order) => sum + calculateOrderTotal(order.id), 0);

    setSummaryData({
      totalReceivables: Math.max(0, totalReceivables),
      totalPayables: totalPendingPersonalChecks,
      checksDueThisWeek: checksDueThisWeek,
      totalSalesThisMonth: totalSalesThisMonth,
    });
  };

  const filterTasks = () => {
    const now = new Date();
    let filterStartDate: Date;
    let filterEndDate: Date;

    // Set date range based on filter
    switch (selectedFilter) {
      case "today":
        filterStartDate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate()
        );
        filterEndDate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + 1
        );
        break;
      case "week":
        filterStartDate = now;
        filterEndDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        break;
      case "month":
        filterStartDate = now;
        filterEndDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        break;
      case "custom":
        filterStartDate = new Date(customDateRange.from);
        filterEndDate = new Date(customDateRange.to);
        break;
      default:
        filterStartDate = now;
        filterEndDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    }

    // Filter tasks by date range
    const filtered = tasks.filter((task) => {
      const taskDate = new Date(task.date);
      return taskDate >= filterStartDate && taskDate <= filterEndDate;
    });

    setFilteredTasks(filtered);
  };

  const generateUpcomingChecks = () => {
    const now = new Date();
    let filterStartDate: Date;
    let filterEndDate: Date;

    // Set date range based on filter
    switch (selectedFilter) {
      case "today":
        filterStartDate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate()
        );
        filterEndDate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + 1
        );
        break;
      case "week":
        filterStartDate = now;
        filterEndDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        break;
      case "month":
        filterStartDate = now;
        filterEndDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        break;
      case "custom":
        filterStartDate = new Date(customDateRange.from);
        filterEndDate = new Date(customDateRange.to);
        break;
      default:
        filterStartDate = now;
        filterEndDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    }

    // Combine customer and personal checks
    const allChecks: Check[] = [];

    // Add customer checks
    customerChecks.forEach((check) => {
      const dueDate = new Date(check.dueDate);
      if (dueDate >= filterStartDate && dueDate <= filterEndDate) {
        allChecks.push({
          id: `customer-${check.id}`,
          customerPayee: check.customerName,
          checkNumber: check.checkNumber,
          amount: check.amount,
          currency: check.currency,
          dueDate: check.dueDate,
          status:
            check.status === "pending"
              ? "pending"
              : check.status === "collected"
              ? "cleared"
              : check.status === "returned"
              ? "cancelled"
              : "pending",
          type: "customer",
          originalId: check.id,
          originalType: "customerCheck",
        });
      }
    });

    // Add personal checks
    personalChecks.forEach((check) => {
      const dueDate = new Date(check.dueDate);
      if (dueDate >= filterStartDate && dueDate <= filterEndDate) {
        allChecks.push({
          id: `personal-${check.id}`,
          customerPayee: check.payee,
          checkNumber: check.checkNumber,
          amount: check.amount,
          currency: check.currency,
          dueDate: check.dueDate,
          status:
            check.status === "pending"
              ? "pending"
              : check.status === "paid"
              ? "cleared"
              : check.status === "returned"
              ? "cancelled"
              : "pending",
          type: "personal",
          originalId: check.id,
          originalType: "personalCheck",
        });
      }
    });

    // Sort by due date and mark overdue
    allChecks.sort(
      (a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime()
    );

    // Mark overdue checks
    allChecks.forEach((check) => {
      if (new Date(check.dueDate) < now && check.status === "pending") {
        check.status = "overdue";
      }
    });

    setUpcomingChecks(allChecks);
  };

  const handleTaskStatusToggle = async (task: Task) => {
    try {
      await updateDoc(doc(db, "tasks", task.id), {
        completed: !task.completed,
      });
      // The live subscription picks up the change automatically.
    } catch (error) {
      console.error("Error updating task status:", error);
      alert("حدث خطأ أثناء تحديث حالة المهمة");
    }
  };

  const handleQuickAction = (action: string) => {
    switch (action) {
      case "add-customer":
        navigate("/customers");
        break;
      case "add-order":
        navigate("/orders");
        break;
      case "add-payment":
        navigate("/payments");
        break;
      case "add-customer-check":
        navigate("/checks");
        break;
      case "add-personal-check":
        navigate("/personal-checks");
        break;
      case "view-calendar":
        navigate("/calendar");
        break;
      default:
        break;
    }
  };

  const handleCheckAction = (check: Check, action: string) => {
    switch (action) {
      case "view":
        if (check.type === "customer") {
          navigate(`/customers/${check.originalId}`);
        } else {
          navigate("/personal-checks");
        }
        break;
      case "edit":
        if (check.type === "customer") {
          navigate("/checks");
        } else {
          navigate("/personal-checks");
        }
        break;
      case "update-status":
        // This would open a modal to update status
        console.log("Update status for check:", check.id);
        break;
      default:
        break;
    }
  };

  const getStatusIcon = (status: Check["status"]) => {
    switch (status) {
      case "cleared":
        return <CheckCircle className="status-icon cleared" />;
      case "overdue":
        return <AlertCircle className="status-icon overdue" />;
      case "pending":
        return <Clock className="status-icon pending" />;
      case "cancelled":
        return <AlertCircle className="status-icon cancelled" />;
      default:
        return <Clock className="status-icon pending" />;
    }
  };

  const getStatusText = (status: Check["status"]) => {
    switch (status) {
      case "cleared":
        return "تم التصفية";
      case "overdue":
        return "متأخر";
      case "pending":
        return "في الانتظار";
      case "cancelled":
        return "ملغي";
      default:
        return "في الانتظار";
    }
  };

  // The headline cards are shekel figures (foreign rows are excluded from
  // them); a listed cheque prints in its own currency.
  const formatCurrency = (amount: number, currency?: unknown) =>
    formatMoney(amount, currency);

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-GB");
  };

  const getDaysUntilDue = (dueDate: string) => {
    const today = new Date();
    const due = new Date(dueDate);
    const diffTime = due.getTime() - today.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) return "متأخر";
    if (diffDays === 0) return "مستحق اليوم";
    if (diffDays === 1) return "مستحق غداً";
    return `مستحق خلال ${diffDays} يوم`;
  };

  const getFilterText = (filter: string) => {
    switch (filter) {
      case "today":
        return "اليوم";
      case "week":
        return "هذا الأسبوع";
      case "month":
        return "هذا الشهر";
      case "custom":
        return "نطاق مخصص";
      default:
        return "اليوم";
    }
  };

  if (loading) {
    return (
      <div className="dashboard-container">
        <div className="loading-spinner">
          <div className="spinner"></div>
          <p>جاري تحميل لوحة التحكم...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="dashboard-container">
      {/* Header */}
      <div className="dashboard-header">
        <div>
          <h1 className="dashboard-title">لوحة التحكم</h1>
          <p className="dashboard-subtitle">نظرة عامة على أعمال الإنشاءات</p>
        </div>

        {/* Filters */}
        <div className="dashboard-filters">
          <button
            className="filter-toggle-btn"
            onClick={() => setShowFilters(!showFilters)}
          >
            <Filter className="filter-icon" />
            المرشحات
          </button>

          {showFilters && (
            <div className="filter-dropdown">
              <button
                className={`filter-option ${
                  selectedFilter === "today" ? "active" : ""
                }`}
                onClick={() => {
                  setSelectedFilter("today");
                  setShowFilters(false);
                }}
              >
                اليوم
              </button>
              <button
                className={`filter-option ${
                  selectedFilter === "week" ? "active" : ""
                }`}
                onClick={() => {
                  setSelectedFilter("week");
                  setShowFilters(false);
                }}
              >
                هذا الأسبوع
              </button>
              <button
                className={`filter-option ${
                  selectedFilter === "month" ? "active" : ""
                }`}
                onClick={() => {
                  setSelectedFilter("month");
                  setShowFilters(false);
                }}
              >
                هذا الشهر
              </button>
              <button
                className={`filter-option ${
                  selectedFilter === "custom" ? "active" : ""
                }`}
                onClick={() => {
                  setSelectedFilter("custom");
                  // Don't close for custom, let user set dates
                }}
              >
                نطاق مخصص
              </button>

              {selectedFilter === "custom" && (
                <div className="custom-date-inputs">
                  <div className="date-inputs-row">
                    <div className="date-input-group">
                      <label>من:</label>
                      <input
                        type="date"
                        value={customDateRange.from}
                        onChange={(e) =>
                          setCustomDateRange({
                            ...customDateRange,
                            from: e.target.value,
                          })
                        }
                        className="date-input"
                      />
                    </div>
                    <div className="date-input-group">
                      <label>إلى:</label>
                      <input
                        type="date"
                        value={customDateRange.to}
                        onChange={(e) =>
                          setCustomDateRange({
                            ...customDateRange,
                            to: e.target.value,
                          })
                        }
                        className="date-input"
                      />
                    </div>
                  </div>
                  <button
                    className="apply-dates-btn"
                    onClick={() => setShowFilters(false)}
                  >
                    تطبيق
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="summary-grid">
        <div className="summary-card receivables">
          <div className="summary-icon">
            <DollarSign />
          </div>
          <div className="summary-content">
            <h3 className="summary-title">إجمالي المستحقات</h3>
            <p className="summary-amount">
              {formatCurrency(summaryData.totalReceivables)}
            </p>
            <p className="summary-subtitle">العملاء يدينون لك</p>
          </div>
        </div>

        <div className="summary-card payables">
          <div className="summary-icon">
            <CreditCard />
          </div>
          <div className="summary-content">
            <h3 className="summary-title">إجمالي المدفوعات</h3>
            <p className="summary-amount">
              {formatCurrency(summaryData.totalPayables)}
            </p>
            <p className="summary-subtitle">شيكاتك الشخصية/ديونك</p>
          </div>
        </div>

        <div className="summary-card checks-due">
          <div className="summary-icon">
            <FileText />
          </div>
          <div className="summary-content">
            <h3 className="summary-title">الشيكات المستحقة هذا الأسبوع</h3>
            <p className="summary-amount">{summaryData.checksDueThisWeek}</p>
            <p className="summary-subtitle">تتطلب انتباه</p>
          </div>
        </div>

        <div className="summary-card monthly-sales">
          <div className="summary-icon">
            <TrendingUp />
          </div>
          <div className="summary-content">
            <h3 className="summary-title">المبيعات الشهرية</h3>
            <p className="summary-amount">
              {formatCurrency(summaryData.totalSalesThisMonth)}
            </p>
            <p className="summary-subtitle">طلبات هذا الشهر</p>
          </div>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="quick-actions-section">
        <h2 className="section-title">الإجراءات السريعة</h2>
        <div className="quick-actions-grid">
          <button
            className="quick-action-btn"
            onClick={() => handleQuickAction("add-customer")}
          >
            <Users className="action-icon" />
            <span>إضافة عميل</span>
          </button>
          <button
            className="quick-action-btn"
            onClick={() => handleQuickAction("add-order")}
          >
            <Package className="action-icon" />
            <span>إضافة طلب</span>
          </button>
          <button
            className="quick-action-btn"
            onClick={() => handleQuickAction("add-payment")}
          >
            <Receipt className="action-icon" />
            <span>تسجيل دفعة</span>
          </button>
          <button
            className="quick-action-btn"
            onClick={() => handleQuickAction("add-customer-check")}
          >
            <FileText className="action-icon" />
            <span>إضافة شيك عميل</span>
          </button>
          <button
            className="quick-action-btn"
            onClick={() => handleQuickAction("add-personal-check")}
          >
            <Banknote className="action-icon" />
            <span>إضافة شيك شخصي</span>
          </button>
          <button
            className="quick-action-btn"
            onClick={() => handleQuickAction("view-calendar")}
          >
            <CalendarDays className="action-icon" />
            <span>عرض التقويم</span>
          </button>
        </div>
      </div>

      {/* Tasks Section */}
      <div className="tasks-section">
        <div className="section-header">
          <h2 className="section-title">المهام</h2>
          <div className="section-actions">
            <span className="filter-badge">
              {getFilterText(selectedFilter)}
            </span>
            {filteredTasks.length > 0 && (
              <span className="tasks-count">{filteredTasks.length} مهمة</span>
            )}
          </div>
        </div>

        <div className="table-container">
          {filteredTasks.length > 0 ? (
            <table className="checks-table">
              <thead>
                <tr>
                  <th>اسم المهمة</th>
                  <th>الوصف</th>
                  <th>التاريخ</th>
                  <th>الملاحظات</th>
                  <th>الحالة</th>
                  <th>الإجراءات السريعة</th>
                </tr>
              </thead>
              <tbody>
                {filteredTasks.map((task) => (
                  <tr
                    key={task.id}
                    className={`check-row ${task.completed ? "completed" : ""}`}
                  >
                    <td>
                      <div className="customer-info">
                        <span className="customer-name">{task.name}</span>
                      </div>
                    </td>
                    <td>
                      <span className="task-description-cell">
                        {task.description}
                      </span>
                    </td>
                    <td>
                      <div className="due-date-info">
                        <span className="due-date">
                          {formatDate(task.date)}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="task-notes-cell">
                        {task.notes || "لا توجد ملاحظات"}
                      </span>
                    </td>
                    <td>
                      <div className="status-cell">
                        {task.completed ? (
                          <>
                            <CheckCircle className="status-icon cleared" />
                            <span className="status-text cleared">مكتملة</span>
                          </>
                        ) : (
                          <>
                            <Clock className="status-icon pending" />
                            <span className="status-text pending">
                              قيد التنفيذ
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="action-buttons">
                        <button
                          className="action-btn view"
                          onClick={() => navigate("/tasks")}
                          title="عرض"
                        >
                          <Eye />
                        </button>
                        <button
                          className="action-btn edit"
                          onClick={() => navigate("/tasks")}
                          title="تعديل"
                        >
                          <Edit />
                        </button>
                        <button
                          className="action-btn update-status"
                          onClick={() => handleTaskStatusToggle(task)}
                          title={
                            task.completed
                              ? "وضع علامة كغير مكتملة"
                              : "وضع علامة كمكتملة"
                          }
                        >
                          {task.completed ? <X /> : <Check />}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="no-checks-message">
              <p>لا توجد مهام في هذه الفترة</p>
              <span>اختر فترة زمنية مختلفة أو أضف مهام جديدة</span>
            </div>
          )}
        </div>
      </div>

      {/* Upcoming Checks Table */}
      <div className="checks-section">
        <div className="section-header">
          <h2 className="section-title">الشيكات القادمة</h2>
          <div className="section-actions">
            <span className="filter-badge">
              {getFilterText(selectedFilter)}
            </span>
            {upcomingChecks.length > 0 && (
              <span className="checks-count">{upcomingChecks.length} شيك</span>
            )}
          </div>
        </div>

        <div className="table-container">
          {upcomingChecks.length > 0 ? (
            <table className="checks-table">
              <thead>
                <tr>
                  <th>العميل/المستفيد</th>
                  <th>رقم الشيك</th>
                  <th>المبلغ</th>
                  <th>تاريخ الاستحقاق</th>
                  <th>الحالة</th>
                  <th>الإجراءات السريعة</th>
                </tr>
              </thead>
              <tbody>
                {upcomingChecks.map((check) => (
                  <tr key={check.id} className={`check-row ${check.status}`}>
                    <td>
                      <div className="customer-info">
                        <span className="customer-name">
                          {check.customerPayee}
                        </span>
                        <span className={`check-type ${check.type}`}>
                          {check.type === "customer" ? "عميل" : "شخصي"}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="check-number">{check.checkNumber}</span>
                    </td>
                    <td>
                      <span className="check-amount">
                        {formatCurrency(check.amount, check.currency)}
                      </span>
                    </td>
                    <td>
                      <div className="due-date-info">
                        <span className="due-date">
                          {formatDate(check.dueDate)}
                        </span>
                        <span className="days-until-due">
                          {getDaysUntilDue(check.dueDate)}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="status-cell">
                        {getStatusIcon(check.status)}
                        <span className={`status-text ${check.status}`}>
                          {getStatusText(check.status)}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="action-buttons">
                        <button
                          className="action-btn view"
                          title="عرض التفاصيل"
                          onClick={() => handleCheckAction(check, "view")}
                        >
                          <Eye />
                        </button>
                        <button
                          className="action-btn edit"
                          title="تعديل"
                          onClick={() => handleCheckAction(check, "edit")}
                        >
                          <Edit />
                        </button>
                        <button
                          className="action-btn update-status"
                          title="تحديث الحالة"
                          onClick={() =>
                            handleCheckAction(check, "update-status")
                          }
                        >
                          <CheckCircle />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="no-checks-message">
              <p>لا توجد شيكات مستحقة في النطاق المحدد</p>
              <span>جرب تغيير الفلتر أو إضافة شيكات جديدة</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
