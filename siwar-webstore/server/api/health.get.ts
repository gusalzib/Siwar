import mongoose from 'mongoose'

export default defineEventHandler((_event) => {
  // Check Mongoose connection readiness (readyState 1 = connected)
  if (mongoose.connection.readyState !== 1) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Database unavailable',
    })
  }

  return {
    status: 'ok',
    db: 'connected',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  }
})

