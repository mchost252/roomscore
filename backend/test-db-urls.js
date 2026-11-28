const { Client } = require('pg');

async function testConnection(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    console.log('Database connection succeeded');
    await client.end();
  } catch {
    console.error('Database connection failed');
    process.exitCode = 1;
  }
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

testConnection(process.env.DATABASE_URL);