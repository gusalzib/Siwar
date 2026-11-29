import mongoose from 'mongoose'

export default defineNitroPlugin((nitroApp) => {
  let isShuttingDown = false

  const handleGracefulShutdown = async () => {
    if (isShuttingDown) return
    isShuttingDown = true

    console.log('[Graceful Shutdown] Received termination signal. Draining in-flight requests...')

    try {
      // Grace period (up to 15 seconds) allowing in-flight requests / webhooks to complete
      await new Promise((resolve) => setTimeout(resolve, 1500))

      if (mongoose.connection.readyState !== 0) {
        console.log('[Graceful Shutdown] Disconnecting from MongoDB...')
        await mongoose.disconnect()
        console.log('[Graceful Shutdown] MongoDB connection closed cleanly.')
      }
    } catch (error) {
      console.error('[Graceful Shutdown] Error during graceful shutdown:', error)
    }
  }

  nitroApp.hooks.hook('close', async () => {
    await handleGracefulShutdown()
  })

  // Listen to SIGTERM and SIGINT in persistent containerized environments (Railway)
  if (typeof process !== 'undefined' && typeof process.on === 'function') {
    process.once('SIGTERM', async () => {
      console.log('[Graceful Shutdown] SIGTERM received from Railway.')
      try {
        await nitroApp.hooks.callHook('close')
      } catch (err) {
        console.error('[Graceful Shutdown] Error calling nitro close hook on SIGTERM:', err)
      }
    })

    process.once('SIGINT', async () => {
      console.log('[Graceful Shutdown] SIGINT received.')
      try {
        await nitroApp.hooks.callHook('close')
      } catch (err) {
        console.error('[Graceful Shutdown] Error calling nitro close hook on SIGINT:', err)
      }
    })
  }
})

