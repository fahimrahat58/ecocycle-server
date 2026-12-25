# ♻️ EcoCycle – Backend API

**A Smart Waste Collection & Recycling Management Platform**

EcoCycle is a backend API for a smart waste collection and recycling management system. It connects customers, waste collection operators, and administrators through a role-based platform to manage waste collection requests, pickup operations, payments, notifications, and recycling activities.

## 🚀 Features

### 🔐 Authentication & Authorization
- Authentication powered by Better Auth.
- JWT-based API authentication and verification.
- Role-based access control.
- Three user roles: `CUSTOMER`, `OPERATOR`, and `ADMIN`.
- Protected routes and permission-based access.

### 👤 Customer Management
- Customer profile management.
- Create and manage waste collection requests.
- Track collection request status.
- View payment history.
- Access recycling results.
- Receive notifications.

### 🚛 Operator Management
- Operator assignment management.
- View assigned collection requests.
- Update collection progress.
- Record actual collected waste quantities.
- Submit collection notes and processing information.

### 🛠️ Admin Management
- Manage customers and operators.
- Manage waste categories.
- Manage service areas.
- Manage recycling centers.
- Review and manage collection requests.
- Monitor payments and platform analytics.

### 💳 Payment Integration
- Stripe Checkout integration.
- Backend-calculated final collection fees.
- Payment status management.
- Stripe webhook signature verification.
- Duplicate payment prevention.

### 📊 Analytics & Notifications
- Customer analytics.
- Operator analytics.
- Admin dashboard analytics.
- Notification management.

### 🤖 AI Waste Management Assistant
- Integrated with Google Gemini API.
- Provides waste classification and recycling guidance.
- Explains waste collection workflows.
- Uses active waste categories from the database for relevant responses.

### ☁️ File Upload
- Cloudinary integration.
- Secure signed uploads.
- File ownership and collection-request access validation.
- Maximum upload size: 5 MiB.

## 🧰 Technology Stack

| Technology | Purpose |
|---|---|
| Node.js | JavaScript runtime |
| Express.js 5 | REST API framework |
| TypeScript | Type-safe development |
| MongoDB | NoSQL database |
| Mongoose | Database modeling |
| Better Auth | Authentication |
| JWT / JOSE | Token verification |
| Zod | Request validation |
| Stripe | Payment processing |
| Cloudinary | File uploads |
| Google Gemini API | AI assistant |
| Helmet | Security headers |
| CORS | Cross-origin resource sharing |
| Morgan | HTTP request logging |

## 🏗️ Project Structure

```text
ecocycle-server/
│
├── api/
│   └── index.js
│
├── src/
│   ├── config/
│   │   ├── database.ts
│   │   └── stripe.ts
│   │
│   ├── middlewares/
│   │   ├── auth.middleware.ts
│   │   ├── role.middleware.ts
│   │   ├── error.middleware.ts
│   │   ├── rateLimit.middleware.ts
│   │   └── requestLogger.middleware.ts
│   │
│   ├── models/
│   │
│   ├── modules/
│   │   ├── admin/
│   │   ├── ai/
│   │   ├── analytics/
│   │   ├── categories/
│   │   ├── collection-requests/
│   │   ├── customer-profile/
│   │   ├── notifications/
│   │   ├── operator-workflow/
│   │   ├── payments/
│   │   ├── recycling-centers/
│   │   ├── service-areas/
│   │   └── uploads/
│   │
│   ├── routes/
│   │   └── index.ts
│   │
│   ├── scripts/
│   │
│   ├── utils/
│   │
│   ├── app.ts
│   └── server.ts
│
├── test/
├── .env.example
├── .gitignore
├── package.json
└── tsconfig.json
```

## 🔄 Collection & Payment Workflow

EcoCycle follows a structured waste collection workflow:

1. Customer creates a waste collection request.
2. Admin reviews and manages the request.
3. An operator is assigned to the collection.
4. Operator collects the waste and records actual quantities.
5. Backend calculates the final collection fee.
6. Customer completes payment through Stripe.
7. Waste processing and recycling information is recorded.
8. Collection and recycling results become available.

## 🔗 API Modules

All application routes are organized under the `/api` prefix.

| Module | Base Route |
|---|---|
| Health Check | `/api/health` |
| Current User | `/api/me` |
| Waste Categories | `/api/categories` |
| Service Areas | `/api/service-areas` |
| Recycling Centers | `/api/recycling-centers` |
| Customer Requests | `/api/customer/collection-requests` |
| Operator Requests | `/api/operator/collection-requests` |
| Admin Dashboard | `/api/admin/dashboard` |
| Admin Customers | `/api/admin/customers` |
| Notifications | `/api/notifications` |
| AI Assistant | `/api/ai` |
| Analytics | `/api/admin/analytics` |
| Customer Analytics | `/api/customer/analytics` |
| Operator Analytics | `/api/operator/analytics` |
| Payments | `/api/customer/payments` |
| File Uploads | `/api/uploads` |
| Stripe Webhooks | `/api/webhooks/stripe` |

## ⚙️ Installation & Setup

### 1. Clone the Repository

```bash
git clone https://github.com/fahimrahat58/ecocycle-server.git

cd ecocycle-server
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Create a `.env` file in the project root and configure the following variables:

```env
MONGODB_URI=mongodb://127.0.0.1:27017

CLIENT_URL=http://localhost:3000
BETTER_AUTH_URL=http://localhost:3000

STRIPE_SECRET_KEY=sk_test_replace_me
STRIPE_WEBHOOK_SECRET=whsec_replace_me
STRIPE_CURRENCY=USD

GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash

CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret

PORT=5000
```

Use your own credentials. Never commit your actual `.env` file or secret keys to GitHub.

### 4. Run the Development Server

```bash
npm run dev
```

Backend server:

```text
http://localhost:5000
```

API health check:

```text
http://localhost:5000/api/health
```

### 5. Build for Production

```bash
npm run build
```

### 6. Start Production Server

```bash
npm start
```

## 🧪 Testing

Run the backend test suite:

```bash
npm test
```

The project includes tests covering authentication middleware, customer and operator workflows, admin management, analytics, notifications, payment status, AI assistant behavior, logging, and error handling.

## 👨‍💻 Admin Bootstrap

An optional script is available to bootstrap an initial admin account.

Configure these environment variables first:

```env
BOOTSTRAP_DB_NAME=ecocycle
INITIAL_ADMIN_NAME=
INITIAL_ADMIN_EMAIL=
INITIAL_ADMIN_PASSWORD=
```

Then run:

```bash
npm run bootstrap:admin
```

## 🔒 Security

- Role-based access control.
- Protected API routes.
- Request validation with Zod.
- Security headers using Helmet.
- Configured CORS allowlist.
- Stripe webhook signature verification.
- Sensitive log data redaction.
- File upload ownership checks.
- Backend-side payment amount calculation.

## 👨‍💻 Author

**Fahim Muntasir Rahat**

MERN Stack Developer

GitHub: [@fahimrahat58](https://github.com/fahimrahat58)

---

⭐ If you find this project interesting, feel free to explore the repository and share your feedback!
