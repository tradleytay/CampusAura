// Provider dashboard backed by Supabase.
(function () {
  const client = window.campusAuraSupabase
  const state = { accommodations: [], marketplace: [], services: [], events: [], analytics: [] }
  let providerApproved = false
  let providerListingAccess = null
  let providerIsAdmin = false
  const imageFiles = { accom: [], market: [], event: [] }
  const maxImageSize = 5 * 1024 * 1024
  const maxImageCount = 10
  let providerGalleryReturnFocus = null

  function setMessage(message, isError) {
    let element = document.getElementById('providerStatus')
    if (!element) {
      element = document.createElement('p')
      element.id = 'providerStatus'
      element.className = 'contact-status'
      element.setAttribute('role', 'status')
      element.setAttribute('aria-live', 'polite')
      document.querySelector('.admin-main')?.prepend(element)
    }
    element.textContent = message
    element.style.color = isError ? 'var(--danger)' : ''
  }

  function showAnalyticsConnectionAlert(status, error) {
    const alert = document.getElementById('providerAnalyticsAlert')
    const message = document.getElementById('providerAnalyticsAlertMessage')
    const detail = document.getElementById('providerAnalyticsAlertDetail')
    if (!alert || !message || !detail) return

    message.textContent = 'Your saved listings are safe, but live updates may be delayed or paused.'
    const technicalMessage = error?.message || ''
    const socketCode = technicalMessage.match(/(?:socket closed:\s*)?(\d{4})/i)?.[1]
    detail.textContent = socketCode === '1006'
      ? 'The browser closed the live connection unexpectedly (socket code 1006). Reload to reconnect.'
      : technicalMessage
        ? `Technical detail: ${technicalMessage}`
        : `Connection status: ${status || 'disconnected'}`
    alert.hidden = false
  }

  function hideAnalyticsConnectionAlert() {
    const alert = document.getElementById('providerAnalyticsAlert')
    if (alert) alert.hidden = true
  }

  function setupAnalyticsConnectionAlert() {
    const retry = document.getElementById('providerAnalyticsRetry')
    const dismiss = document.getElementById('providerAnalyticsDismiss')
    retry?.addEventListener('click', () => window.location.reload())
    dismiss?.addEventListener('click', hideAnalyticsConnectionAlert)
  }

  function formatPrice(value) {
    return `K${Number(value || 0).toLocaleString()}`
  }

  function canManageSection(section) {
    return providerIsAdmin || (providerListingAccess === null
      ? section !== 'events'
      : providerListingAccess.includes(section))
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    }[character]))
  }

  function renderImagePreviews(key) {
    const preview = document.getElementById(`${key}ImagePreview`)
    const dropzone = document.querySelector(`[data-image-picker="${key}"] .provider-dropzone`)
    if (!preview) return
    preview.replaceChildren()
    imageFiles[key].forEach((selection, index) => {
      const card = document.createElement('div')
      card.className = 'provider-image-preview-item'
      const image = document.createElement('img')
      image.src = selection.previewUrl
      image.alt = selection.file.name
      const name = document.createElement('span')
      name.textContent = selection.file.name
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'provider-image-remove'
      remove.textContent = 'Remove'
      remove.setAttribute('aria-label', `Remove ${selection.file.name}`)
      remove.addEventListener('click', () => {
        URL.revokeObjectURL(selection.previewUrl)
        imageFiles[key].splice(index, 1)
        renderImagePreviews(key)
      })
      card.append(image, name, remove)
      preview.appendChild(card)
    })
    preview.hidden = imageFiles[key].length === 0
    dropzone?.classList.toggle('has-image', imageFiles[key].length > 0)
  }

  function setupImagePicker(key) {
    const picker = document.querySelector(`[data-image-picker="${key}"]`)
    const input = document.getElementById(`${key}ImageFile`)
    const dropzone = picker?.querySelector('.provider-dropzone')
    if (!picker || !input || !dropzone) return

    const addFiles = files => {
      const incoming = [...(files || [])]
      if (!incoming.length) return
      if (imageFiles[key].length + incoming.length > maxImageCount) {
        setMessage(`Choose up to ${maxImageCount} photos for one listing.`, true)
        return
      }
      const invalid = incoming.find(file => !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > maxImageSize)
      if (invalid) {
        setMessage(invalid.size > maxImageSize
          ? `${invalid.name} is larger than 5 MB. Choose a smaller photo.`
          : `${invalid.name} is not supported. Choose JPG, PNG, or WebP photos.`, true)
        return
      }
      const existing = new Set(imageFiles[key].map(item => `${item.file.name}:${item.file.size}:${item.file.lastModified}`))
      incoming.forEach(file => {
        const signature = `${file.name}:${file.size}:${file.lastModified}`
        if (existing.has(signature)) return
        existing.add(signature)
        imageFiles[key].push({ file, previewUrl: URL.createObjectURL(file) })
      })
      renderImagePreviews(key)
      setMessage(`${imageFiles[key].length} photo${imageFiles[key].length === 1 ? '' : 's'} selected.`)
    }

    input.addEventListener('change', () => {
      addFiles(input.files)
      input.value = ''
    })
    dropzone.addEventListener('click', () => input.click())
    dropzone.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        input.click()
      }
    })
    dropzone.addEventListener('dragover', event => {
      event.preventDefault()
      dropzone.classList.add('is-dragging')
    })
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragging'))
    dropzone.addEventListener('drop', event => {
      event.preventDefault()
      dropzone.classList.remove('is-dragging')
      addFiles(event.dataTransfer.files)
    })
    picker.addEventListener('paste', event => addFiles(event.clipboardData.files))
    document.addEventListener('paste', event => {
      if (document.activeElement?.closest(`[data-image-picker="${key}"]`)) {
        addFiles(event.clipboardData.files)
      }
    })
  }

  function clearImageSelection(key) {
    imageFiles[key].forEach(selection => URL.revokeObjectURL(selection.previewUrl))
    imageFiles[key] = []
    renderImagePreviews(key)
  }

  async function removeUploadedImages(uploads) {
    const paths = uploads.map(upload => upload.path)
    if (!paths.length) return
    const { error } = await client.storage.from('listing-images').remove(paths)
    if (error) console.warn('Could not clean up uploaded provider photos:', error)
  }

  async function uploadImages(key, userId, prefix) {
    const uploads = []
    try {
      for (const { file } of imageFiles[key]) {
        const extension = file.name.split('.').pop()?.toLowerCase() || 'jpg'
        const uniqueId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
        const path = `${userId}/${prefix}-${uniqueId}.${extension}`
        const { error } = await client.storage.from('listing-images').upload(path, file, {
          cacheControl: '3600',
          contentType: file.type,
          upsert: false
        })
        if (error) throw error
        const { data } = client.storage.from('listing-images').getPublicUrl(path)
        uploads.push({ path, url: data.publicUrl })
      }
      return uploads
    } catch (error) {
      await removeUploadedImages(uploads)
      throw error
    }
  }

  function getProviderImageUrls(item) {
    const urls = [...new Set((Array.isArray(item.image_urls) ? item.image_urls : []).map(url => String(url || '').trim()).filter(Boolean))]
    const primary = String(item.image_url || '').trim()
    if (primary && !urls.includes(primary)) urls.unshift(primary)
    return urls.length ? urls : ['images/room1.jpeg']
  }

  function safeProviderImageUrl(value) {
    const fallback = 'images/room1.jpeg'
    try {
      const url = new URL(String(value || ''), window.location.href)
      return url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === window.location.origin) ? url.href : fallback
    } catch {
      return fallback
    }
  }

  function openProviderGallery(kind, id, trigger) {
    const collection = kind === 'accommodation' ? state.accommodations : state.marketplace
    const item = collection.find(entry => String(entry.id) === String(id))
    if (!item) return
    const modal = document.getElementById('providerGalleryModal')
    const title = document.getElementById('providerGalleryTitle')
    const mainImage = document.getElementById('providerGalleryMainImage')
    const thumbs = document.getElementById('providerGalleryThumbs')
    const urls = getProviderImageUrls(item)
    providerGalleryReturnFocus = trigger || document.activeElement
    title.textContent = `${item.title || 'Listing'} · ${urls.length} photo${urls.length === 1 ? '' : 's'}`
    mainImage.src = safeProviderImageUrl(urls[0])
    mainImage.alt = item.title || 'Listing photo'
    thumbs.replaceChildren()
    if (urls.length > 1) {
      urls.forEach((url, index) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = `provider-gallery-thumb${index === 0 ? ' is-active' : ''}`
        button.dataset.galleryIndex = String(index)
        button.setAttribute('aria-label', `Show photo ${index + 1}`)
        button.setAttribute('aria-current', String(index === 0))
        const image = document.createElement('img')
        image.src = safeProviderImageUrl(url)
        image.alt = ''
        button.appendChild(image)
        thumbs.appendChild(button)
      })
    }
    modal.dataset.galleryUrls = JSON.stringify(urls)
    modal.classList.add('is-open')
    modal.setAttribute('aria-hidden', 'false')
    document.body.classList.add('modal-open')
    modal.querySelector('.provider-gallery-close')?.focus()
  }

  function closeProviderGallery() {
    const modal = document.getElementById('providerGalleryModal')
    modal.classList.remove('is-open')
    modal.setAttribute('aria-hidden', 'true')
    document.body.classList.remove('modal-open')
    providerGalleryReturnFocus?.focus()
    providerGalleryReturnFocus = null
  }

  function setupProviderGallery() {
    const modal = document.getElementById('providerGalleryModal')
    if (!modal) return
    modal.addEventListener('click', event => {
      if (event.target.closest('[data-provider-gallery-close]')) {
        closeProviderGallery()
        return
      }
      const button = event.target.closest('[data-gallery-index]')
      if (!button) return
      const urls = JSON.parse(modal.dataset.galleryUrls || '[]')
      const url = urls[Number(button.dataset.galleryIndex)]
      if (!url) return
      const image = document.getElementById('providerGalleryMainImage')
      image.src = safeProviderImageUrl(url)
      modal.querySelectorAll('[data-gallery-index]').forEach(thumb => {
        const active = thumb === button
        thumb.classList.toggle('is-active', active)
        thumb.setAttribute('aria-current', String(active))
      })
    })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !modal.classList.contains('is-open')) return
      closeProviderGallery()
    })
    document.addEventListener('click', event => {
      const button = event.target.closest('[data-provider-gallery]')
      if (button) openProviderGallery(button.dataset.providerGallery, button.dataset.id, button)
    })
  }

  async function loadData(user) {
    const queries = [
      ['accommodations', client.from('accommodations').select('*').eq('owner_id', user.id).order('created_at', { ascending: false })],
      ['marketplace', client.from('marketplace_items').select('*').eq('seller_id', user.id).order('created_at', { ascending: false })],
      ['events', client.from('events').select('*').eq('organizer_id', user.id).order('event_date', { ascending: true })],
      ['analytics', client.rpc('get_provider_listing_analytics')]
    ]
    const failedSections = []
    await Promise.all(queries.map(async ([section, query]) => {
      try {
        const { data, error } = await query
        if (error) throw error
        if (section === 'accommodations') state.accommodations = data || []
        if (section === 'marketplace') state.marketplace = data || []
        if (section === 'events') state.events = data || []
        if (section === 'analytics') state.analytics = data || []
      } catch (error) {
        failedSections.push(section)
        console.error(`Could not load provider ${section}:`, error)
      }
    }))
    if (failedSections.length) {
      setMessage(`Some provider sections could not load: ${failedSections.join(', ')}. Check Supabase migrations and policies.`, true)
    }
  }

  function render() {
    const all = [...state.accommodations, ...state.marketplace, ...state.services]
    const analyticsById = new Map(state.analytics.map(item => [item.entity_id, item]))
    const totalViews = state.analytics.reduce((total, item) => total + Number(item.view_count || 0), 0)
    const totalInquiries = state.analytics.reduce((total, item) => total + Number(item.inquiry_count || 0), 0)
    const active = all.filter(item => item.status === 'published').length
    const activeAccommodations = state.accommodations.filter(item => item.status === 'published').length
    const pendingAccommodations = state.accommodations.filter(item => item.status === 'pending').length
    const activeMarketplace = state.marketplace.filter(item => item.status === 'published').length + state.services.filter(item => item.status === 'published').length
    const pendingMarketplace = state.marketplace.filter(item => item.status === 'pending').length + state.services.filter(item => item.status === 'pending').length
    const soldMarketplace = state.marketplace.filter(item => item.status === 'sold').length
    const now = Date.now()
    const upcomingEvents = state.events.filter(item => {
      const eventDate = new Date(item.event_date).getTime()
      return item.status === 'published' && Number.isFinite(eventDate) && eventDate >= now
    }).length
    const pendingEvents = state.events.filter(item => item.status === 'draft' || item.status === 'pending').length
    const accommodationInquiries = state.accommodations.reduce((total, item) => total + Number(analyticsById.get(item.id)?.inquiry_count || 0), 0)
    const marketplaceInquiries = state.marketplace.reduce((total, item) => total + Number(analyticsById.get(item.id)?.inquiry_count || 0), 0)
    document.getElementById('statListings').textContent = all.length
    document.getElementById('statActive').textContent = active
    document.getElementById('statViews').textContent = totalViews.toLocaleString()
    document.getElementById('statInquiries').textContent = totalInquiries.toLocaleString()
    document.getElementById('analyticsListings').textContent = all.length
    document.getElementById('analyticsViews').textContent = totalViews.toLocaleString()
    document.getElementById('analyticsInquiries').textContent = totalInquiries.toLocaleString()
    document.getElementById('analyticsConversion').textContent = `${totalViews ? (totalInquiries / totalViews * 100).toFixed(1) : '0.0'}%`
    document.getElementById('overviewAccomCount').textContent = activeAccommodations
    document.getElementById('overviewAccomPending').textContent = pendingAccommodations
    document.getElementById('overviewAccomInquiries').textContent = accommodationInquiries.toLocaleString()
    document.getElementById('overviewMarketCount').textContent = activeMarketplace
    document.getElementById('overviewMarketPending').textContent = pendingMarketplace
    document.getElementById('overviewMarketSold').textContent = soldMarketplace
    document.getElementById('overviewMarketInquiries').textContent = marketplaceInquiries.toLocaleString()
    document.getElementById('overviewEventUpcoming').textContent = upcomingEvents.toLocaleString()
    document.getElementById('overviewEventPending').textContent = pendingEvents.toLocaleString()

    const analyticsBars = document.getElementById('analyticsBars')
    analyticsBars.replaceChildren()
    if (!all.length) {
      const empty = document.createElement('p')
      empty.className = 'admin-recent-empty'
      empty.textContent = 'Create a listing to start tracking its views and contact clicks.'
      analyticsBars.appendChild(empty)
    } else {
      const listingMetrics = all.map(item => ({
        title: item.title,
        views: Number(analyticsById.get(item.id)?.view_count || 0)
      }))
      const maxViews = Math.max(1, ...listingMetrics.map(item => item.views))
      listingMetrics.forEach(item => {
        const row = document.createElement('div')
        row.className = 'provider-analytics-row'
        const title = document.createElement('span')
        title.className = 'provider-analytics-title'
        title.textContent = item.title
        const track = document.createElement('div')
        track.className = 'provider-analytics-track'
        const fill = document.createElement('div')
        fill.className = 'provider-analytics-fill'
        fill.style.width = `${item.views / maxViews * 100}%`
        track.appendChild(fill)
        const count = document.createElement('strong')
        count.textContent = item.views.toLocaleString()
        row.append(title, track, count)
        analyticsBars.appendChild(row)
      })
    }

    document.getElementById('accomTable').innerHTML = state.accommodations.map(item => `
      <tr><td><strong>${escapeHtml(item.title)}</strong><br><span class="muted small">${escapeHtml([item.room_type, item.description || ''].filter(Boolean).join(' · '))}</span></td>
      <td>${escapeHtml(item.location)}</td><td>${formatPrice(item.price)}/mo</td><td><button class="provider-gallery-open" type="button" data-provider-gallery="accommodation" data-id="${escapeHtml(item.id)}">View photos (${getProviderImageUrls(item).length})</button></td><td><span class="status-pill status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></td><td>${Number(analyticsById.get(item.id)?.view_count || 0).toLocaleString()}</td>
      <td>${providerApproved ? `<button class="provider-edit" type="button" data-edit-kind="accommodation" data-id="${escapeHtml(item.id)}">Edit</button><button class="admin-delete" type="button" data-kind="accommodation" data-id="${escapeHtml(item.id)}" aria-label="Delete ${escapeHtml(item.title)}">Delete</button>` : ''}</td></tr>
    `).join('') || '<tr><td colspan="7" class="admin-recent-empty">Your properties will appear here. Use the form above to add one.</td></tr>'

    const offers = state.marketplace.map(item => ({
      ...item,
      offerType: item.listing_type === 'service' ? 'Service' : 'Product'
    }))
    document.getElementById('marketTable').innerHTML = offers.map(item => `
      <tr><td><strong>${escapeHtml(item.title)}</strong></td><td>${escapeHtml(item.offerType || 'Product')}</td>
      <td>${formatPrice(item.price)}</td><td><button class="provider-gallery-open" type="button" data-provider-gallery="marketplace" data-id="${escapeHtml(item.id)}">View photos (${getProviderImageUrls(item).length})</button></td><td><span class="status-pill status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></td><td>${Number(analyticsById.get(item.id)?.view_count || 0).toLocaleString()}</td>
      <td>${providerApproved ? `<button class="provider-edit" type="button" data-edit-kind="marketplace" data-id="${escapeHtml(item.id)}">Edit</button><button class="admin-delete" type="button" data-kind="marketplace" data-id="${escapeHtml(item.id)}" aria-label="Delete ${escapeHtml(item.title)}">Delete</button>` : ''}</td></tr>
    `).join('') || '<tr><td colspan="7" class="admin-recent-empty">Your products and services will appear here. Use the form above to add one.</td></tr>'

    document.getElementById('providerEventTable').innerHTML = state.events.map(item => {
      const eventDate = new Date(item.event_date)
      const formattedDate = Number.isNaN(eventDate.getTime()) ? 'Date unavailable' : eventDate.toLocaleString()
      const status = item.status === 'draft' || item.status === 'pending' ? 'Pending review' : item.status
      return `<tr><td><strong>${escapeHtml(item.title)}</strong><br><span class="muted small">${escapeHtml(item.description || '')}</span></td>
        <td>${escapeHtml(formattedDate)}</td><td>${escapeHtml(item.organizer_name || '')}</td>
        <td><span class="status-pill status-${escapeHtml(item.status)}">${escapeHtml(status)}</span></td>
        <td>${providerApproved ? `<button class="provider-edit" type="button" data-edit-kind="event" data-id="${escapeHtml(item.id)}">Edit</button><button class="admin-delete" type="button" data-kind="event" data-id="${escapeHtml(item.id)}" aria-label="Delete ${escapeHtml(item.title)}">Delete</button>` : ''}</td></tr>`
    }).join('') || '<tr><td colspan="5" class="admin-recent-empty">Your events will appear here. Use the form above to submit one.</td></tr>'

    document.getElementById('overviewInquiries').textContent = totalInquiries
      ? `${totalInquiries.toLocaleString()} contact clicks across your listings.`
      : 'No contact clicks yet. Listing activity updates here in real time.'
    document.getElementById('inboxList').innerHTML = '<div class="admin-recent-empty">Per-listing click counts appear in Analytics. Direct messages are not available yet.</div>'
    document.getElementById('inboxCount').textContent = '(' + totalInquiries.toLocaleString() + ' total)'
  }

  function setupForms(user) {
    setupImagePicker('accom')
    setupImagePicker('market')
    setupImagePicker('event')
    document.getElementById('formAccom').addEventListener('submit', async event => {
      event.preventDefault()
      if (!event.target.reportValidity()) return
      const button = event.target.querySelector('button[type="submit"]')
      let uploads = []
      button.disabled = true
      try {
        uploads = await uploadImages('accom', user.id, 'accommodation')
        const imageUrls = uploads.length ? uploads.map(upload => upload.url) : ['images/room1.jpeg']
        const { error } = await client.from('accommodations').insert({
          owner_id: user.id,
          title: document.getElementById('accomTitle').value.trim(),
          location: document.getElementById('accomLocation').value.trim(),
          price: Number(document.getElementById('accomPrice').value),
          room_type: document.getElementById('accomRoomType').value,
          distance_km: document.getElementById('accomDistance').value === '' ? null : Number(document.getElementById('accomDistance').value),
          deposit: Number(document.getElementById('accomDeposit').value || 0),
          furnishing: document.getElementById('accomFurnished').value,
          bathroom_type: document.getElementById('accomBathroom').value,
          kitchen_type: document.getElementById('accomKitchen').value,
          available_from: document.getElementById('accomAvailableFrom').value || null,
          max_occupants: Number(document.getElementById('accomOccupants').value || 1),
          utilities_included: [...document.querySelectorAll('[name="accomUtilities"]:checked')].map(input => input.value),
          amenities: [...document.querySelectorAll('[name="accomAmenities"]:checked')].map(input => input.value),
          transport_details: document.getElementById('accomTransport').value.trim(),
          image_url: imageUrls[0],
          image_urls: imageUrls,
          description: document.getElementById('accomDesc').value.trim(),
          status: 'pending'
        })
        if (error) throw error
        event.target.reset()
        clearImageSelection('accom')
        setMessage('Accommodation and photos submitted for review.')
        await loadData(user)
        render()
      } catch (error) {
        await removeUploadedImages(uploads)
        setMessage(`Could not submit accommodation: ${error.message}`, true)
      } finally {
        button.disabled = false
      }
    })

    document.getElementById('formMarket').addEventListener('submit', async event => {
      event.preventDefault()
      if (!event.target.reportValidity()) return
      const button = event.target.querySelector('button[type="submit"]')
      let uploads = []
      button.disabled = true
      try {
        uploads = await uploadImages('market', user.id, 'offer')
        const imageUrls = uploads.length ? uploads.map(upload => upload.url) : ['images/books.jpeg']
        const offerType = document.getElementById('marketOfferType').value
        const { error } = await client.from('marketplace_items').insert({
          seller_id: user.id,
          title: document.getElementById('marketTitle').value.trim(),
          seller_display_name: document.getElementById('marketDisplayName').value.trim() || null,
          price: Number(document.getElementById('marketPrice').value),
          listing_type: offerType,
          category: document.getElementById('marketCategory').value.trim(),
          image_url: imageUrls[0],
          image_urls: imageUrls,
          description: document.getElementById('marketDesc').value.trim(),
          status: 'pending'
        })
        if (error) throw error
        event.target.reset()
        clearImageSelection('market')
        setMessage(`${offerType === 'service' ? 'Service' : 'Marketplace item'} and photos submitted for review.`)
        await loadData(user)
        render()
      } catch (error) {
        await removeUploadedImages(uploads)
        setMessage(`Could not submit listing: ${error.message}`, true)
      } finally {
        button.disabled = false
      }
    })

    document.getElementById('formEvent').addEventListener('submit', async event => {
      event.preventDefault()
      if (!event.target.reportValidity()) return
      const button = event.target.querySelector('button[type="submit"]')
      const eventDate = new Date(document.getElementById('providerEventDate').value)
      if (Number.isNaN(eventDate.getTime())) {
        setMessage('Enter a valid event date and time.', true)
        return
      }
      let uploads = []
      button.disabled = true
      try {
        uploads = await uploadImages('event', user.id, 'event')
        const imageUrls = uploads.length ? uploads.map(upload => upload.url) : ['images/event1.jpeg']
        const { error } = await client.from('events').insert({
          organizer_id: user.id,
          organizer_name: document.getElementById('providerEventOrganizer').value.trim(),
          title: document.getElementById('providerEventTitle').value.trim(),
          event_date: eventDate.toISOString(),
          location: document.getElementById('providerEventLocation').value.trim(),
          description: document.getElementById('providerEventDescription').value.trim(),
          image_url: imageUrls[0],
          image_urls: imageUrls,
          event_type: document.getElementById('providerEventType').value,
          status: 'draft'
        })
        if (error) throw error
        event.target.reset()
        clearImageSelection('event')
        setMessage('Event submitted for administrator review.')
        try {
          await loadData(user)
          render()
        } catch (refreshError) {
          setMessage(`Event was submitted, but the dashboard could not refresh: ${refreshError.message}`, true)
        }
      } catch (error) {
        await removeUploadedImages(uploads)
        setMessage(`Could not submit event: ${error.message}`, true)
      } finally {
        button.disabled = false
      }
    })
  }

  function setupActions(user) {
    document.addEventListener('click', async event => {
      const button = event.target.closest('.admin-delete')
      if (!button) return
      const collections = {
        accommodation: { table: 'accommodations', ownerColumn: 'owner_id', items: state.accommodations },
        event: { table: 'events', ownerColumn: 'organizer_id', items: state.events },
        marketplace: { table: 'marketplace_items', ownerColumn: 'seller_id', items: state.marketplace }
      }
      const kind = button.dataset.kind
      const collection = collections[kind]
      if (!collection) {
        setMessage('Could not identify this listing type. Refresh the dashboard and try again.', true)
        return
      }
      const item = collection.items.find(listing => String(listing.id) === button.dataset.id)
      const title = item?.title || 'this listing'
      if (!window.confirm(`Delete "${title}"? This action cannot be undone.`)) return

      button.disabled = true
      setMessage(`Deleting "${title}"…`)
      try {
        const { data, error } = await client.from(collection.table)
          .delete()
          .eq('id', button.dataset.id)
          .eq(collection.ownerColumn, user.id)
          .select('id')
          .maybeSingle()
        if (error) throw error
        if (!data) throw new Error('The listing was not found or is no longer available to delete.')

        try {
          await loadData(user)
          render()
          setMessage(`"${title}" was deleted.`)
        } catch (refreshError) {
          setMessage(`"${title}" was deleted, but the dashboard could not refresh: ${refreshError.message}`, true)
        }
      } catch (error) {
        button.disabled = false
        setMessage(`Could not delete "${title}": ${error.message}`, true)
      }
    })
  }

  function setupListingEditor(user) {
    const modal = document.getElementById('providerEditModal')
    const form = document.getElementById('providerEditForm')
    if (!modal || !form) return
    let returnFocusTarget = null

    const close = () => {
      if (!modal.classList.contains('is-open')) return
      modal.classList.remove('is-open')
      modal.setAttribute('aria-hidden', 'true')
      document.body.classList.remove('modal-open')
      const fallbackTarget = document.querySelector('.admin-tab[aria-selected="true"]')
      const focusTarget = returnFocusTarget?.isConnected ? returnFocusTarget : fallbackTarget
      returnFocusTarget = null
      focusTarget?.focus()
    }

    const trapFocus = event => {
      const dialog = modal.querySelector('[role="dialog"]')
      const focusable = [...dialog.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )].filter(element => !element.closest('[hidden]') && element.getClientRects().length > 0)
      if (!focusable.length) {
        event.preventDefault()
        dialog.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!dialog.contains(document.activeElement)) {
        event.preventDefault()
        const edge = event.shiftKey ? last : first
        edge.focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('click', event => {
      const editButton = event.target.closest('[data-edit-kind]')
      if (editButton) {
        const kind = editButton.dataset.editKind
        const section = kind === 'accommodation' ? 'accommodation' : kind === 'marketplace' ? 'marketplace' : 'events'
        if (!providerApproved || !canManageSection(section)) {
          setMessage('Your account is not approved to edit this listing.', true)
          return
        }
        const items = kind === 'accommodation' ? state.accommodations : kind === 'marketplace' ? state.marketplace : state.events
        const item = items.find(listing => listing.id === editButton.dataset.id)
        if (!item) {
          setMessage('Could not find that listing. Refresh the dashboard and try again.', true)
          return
        }

        form.dataset.kind = kind
        form.dataset.id = item.id
        document.getElementById('providerEditTitle').textContent = kind === 'accommodation'
          ? 'Edit accommodation'
          : kind === 'marketplace'
            ? 'Edit product or service'
            : 'Edit campus event'
        document.getElementById('providerEditName').value = item.title || ''
        document.getElementById('providerEditLocation').value = item.location || ''
        document.getElementById('providerEditRoomType').value = item.room_type || 'Other'
        document.getElementById('providerEditDistance').value = item.distance_km ?? ''
        document.getElementById('providerEditDeposit').value = item.deposit ?? 0
        document.getElementById('providerEditFurnished').value = item.furnishing || 'unfurnished'
        document.getElementById('providerEditBathroom').value = item.bathroom_type || 'not specified'
        document.getElementById('providerEditKitchen').value = item.kitchen_type || 'not specified'
        document.getElementById('providerEditAvailableFrom').value = item.available_from || ''
        document.getElementById('providerEditOccupants').value = item.max_occupants ?? 1
        document.getElementById('providerEditTransport').value = item.transport_details || ''
        document.getElementById('providerEditUtilities').value = (item.utilities_included || []).join(', ')
        document.getElementById('providerEditAmenities').value = (item.amenities || []).join(', ')
        document.getElementById('providerEditPrice').value = item.price ?? ''
        document.getElementById('providerEditDescription').value = item.description || ''
        document.getElementById('providerEditSeller').value = item.seller_display_name || ''
        document.getElementById('providerEditCategory').value = item.category || 'Other'
        document.getElementById('providerEditType').value = item.listing_type || 'product'
        const eventDate = item.event_date ? new Date(item.event_date) : null
        if (eventDate && Number.isFinite(eventDate.getTime())) {
          eventDate.setMinutes(eventDate.getMinutes() - eventDate.getTimezoneOffset())
          document.getElementById('providerEditEventDate').value = eventDate.toISOString().slice(0, 16)
        } else {
          document.getElementById('providerEditEventDate').value = ''
        }
        document.getElementById('providerEditEventLocation').value = item.location || ''
        document.getElementById('providerEditEventOrganizer').value = item.organizer_name || ''
        document.getElementById('providerEditEventType').value = item.event_type || 'social'
        document.getElementById('providerEditAccommodationFields').hidden = kind !== 'accommodation'
        document.getElementById('providerEditMarketplaceFields').hidden = kind !== 'marketplace'
        document.getElementById('providerEditEventFields').hidden = kind !== 'event'
        document.getElementById('providerEditLocation').required = kind === 'accommodation'
        document.getElementById('providerEditCategory').required = kind === 'marketplace'
        document.getElementById('providerEditEventDate').required = kind === 'event'
        document.getElementById('providerEditEventLocation').required = kind === 'event'
        document.getElementById('providerEditEventOrganizer').required = kind === 'event'
        document.getElementById('providerEditStatus').textContent = ''
        document.getElementById('providerEditPrice').closest('label').hidden = kind === 'event'
        document.getElementById('providerEditPrice').required = kind !== 'event'
        returnFocusTarget = editButton
        modal.classList.add('is-open')
        modal.setAttribute('aria-hidden', 'false')
        document.body.classList.add('modal-open')
        document.getElementById('providerEditName').focus()
        return
      }

      if (event.target.closest('[data-provider-edit-close]')) close()
    })

    document.addEventListener('keydown', event => {
      if (!modal.classList.contains('is-open')) return
      if (event.key === 'Escape') {
        close()
      } else if (event.key === 'Tab') {
        trapFocus(event)
      }
    })

    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (!form.reportValidity()) return
      const kind = form.dataset.kind
      const table = kind === 'accommodation' ? 'accommodations' : kind === 'marketplace' ? 'marketplace_items' : 'events'
      const ownerColumn = kind === 'accommodation' ? 'owner_id' : kind === 'marketplace' ? 'seller_id' : 'organizer_id'
      const updates = {
        title: document.getElementById('providerEditName').value.trim(),
        description: document.getElementById('providerEditDescription').value.trim()
      }
      if (kind === 'accommodation') {
        updates.price = Number(document.getElementById('providerEditPrice').value)
        updates.location = document.getElementById('providerEditLocation').value.trim()
        updates.room_type = document.getElementById('providerEditRoomType').value
        updates.distance_km = document.getElementById('providerEditDistance').value === '' ? null : Number(document.getElementById('providerEditDistance').value)
        updates.deposit = Number(document.getElementById('providerEditDeposit').value || 0)
        updates.furnishing = document.getElementById('providerEditFurnished').value
        updates.bathroom_type = document.getElementById('providerEditBathroom').value
        updates.kitchen_type = document.getElementById('providerEditKitchen').value
        updates.available_from = document.getElementById('providerEditAvailableFrom').value || null
        updates.max_occupants = Number(document.getElementById('providerEditOccupants').value || 1)
        updates.transport_details = document.getElementById('providerEditTransport').value.trim()
        updates.utilities_included = document.getElementById('providerEditUtilities').value.split(',').map(value => value.trim()).filter(Boolean)
        updates.amenities = document.getElementById('providerEditAmenities').value.split(',').map(value => value.trim()).filter(Boolean)
      } else if (kind === 'marketplace') {
        updates.price = Number(document.getElementById('providerEditPrice').value)
        updates.seller_display_name = document.getElementById('providerEditSeller').value.trim() || null
        updates.category = document.getElementById('providerEditCategory').value
        updates.listing_type = document.getElementById('providerEditType').value
      } else {
        const eventDate = new Date(document.getElementById('providerEditEventDate').value)
        if (Number.isNaN(eventDate.getTime())) throw new Error('Enter a valid event date and time.')
        updates.event_date = eventDate.toISOString()
        updates.location = document.getElementById('providerEditEventLocation').value.trim()
        updates.organizer_name = document.getElementById('providerEditEventOrganizer').value.trim()
        updates.event_type = document.getElementById('providerEditEventType').value
      }

      const submit = form.querySelector('button[type="submit"]')
      const status = document.getElementById('providerEditStatus')
      submit.disabled = true
      status.textContent = 'Saving changes…'
      try {
        const { data, error } = await client.from(table)
          .update(updates)
          .eq('id', form.dataset.id)
          .eq(ownerColumn, user.id)
          .select('id')
          .maybeSingle()
        if (error) throw error
        if (!data) throw new Error('The listing was not found or is no longer available to edit.')
        await loadData(user)
        render()
        setMessage('Listing changes saved.')
        close()
      } catch (error) {
        status.textContent = `Could not save changes: ${error.message}`
        setMessage(`Could not save listing changes: ${error.message}`, true)
      } finally {
        submit.disabled = false
      }
    })
  }

  function setupSignOut() {
    const signOutBtn = document.getElementById('signOutBtn')
    if (!signOutBtn) return
    signOutBtn.addEventListener('click', async () => {
      signOutBtn.disabled = true
      const { error } = await client.auth.signOut()
      if (error) {
        signOutBtn.disabled = false
        setMessage(`Could not sign out: ${error.message}`, true)
        return
      }
      window.location.href = 'auth.html'
    })
  }

  function setupProviderSettings(user, profile) {
    const profileForm = document.getElementById('providerSettingsForm')
    const profileStatus = document.getElementById('providerSettingsStatus')
    const notificationForm = document.getElementById('providerNotificationForm')
    const notificationStatus = document.getElementById('providerNotificationStatus')
    const allowedSections = providerIsAdmin
      ? ['Accommodation', 'Marketplace', 'Events']
      : (providerListingAccess === null ? ['Accommodation', 'Marketplace'] : providerListingAccess.map(section => ({
        accommodation: 'Accommodation',
        marketplace: 'Marketplace',
        events: 'Events'
      }[section])))
    const verificationStatus = profile.verification_status || 'pending'
    const verificationLabels = { pending: 'Under review', approved: 'Approved', rejected: 'Not approved' }

    document.getElementById('providerSettingsName').value = profile.full_name || user.user_metadata?.full_name || ''
    document.getElementById('providerSettingsPhone').value = profile.phone || user.user_metadata?.phone || ''
    document.getElementById('providerSettingsEmail').value = user.email || ''
    document.getElementById('providerSettingsVerification').textContent = verificationLabels[verificationStatus] || 'Not submitted'
    document.getElementById('providerSettingsVerificationHelp').textContent = verificationStatus === 'approved'
      ? 'Your provider account is approved. Keep your contact and listing information up to date.'
      : verificationStatus === 'rejected'
        ? `Your application was not approved${profile.rejection_reason ? `: ${profile.rejection_reason}` : ''}. Contact support for next steps.`
        : 'Submit a government-issued photo ID, such as a national ID or passport, for review. Listing actions remain locked until approval.'
    const verificationLink = document.getElementById('providerSettingsVerificationLink')
    if (verificationStatus === 'rejected') {
      verificationLink.href = 'contact.html'
      verificationLink.textContent = 'Contact CampusAura support'
    } else if (verificationStatus === 'approved') {
      verificationLink.href = 'verify.html'
      verificationLink.textContent = 'View verification information'
    }
    document.getElementById('providerSettingsEligibility').textContent = allowedSections.join(', ') || 'No sections assigned'
    document.querySelectorAll('[name="providerNotificationPreference"]').forEach(input => {
      input.checked = profile.notification_preferences?.[input.value] === true
    })

    profileForm.addEventListener('submit', async event => {
      event.preventDefault()
      if (!profileForm.reportValidity()) return
      const submit = profileForm.querySelector('[type="submit"]')
      submit.disabled = true
      profileStatus.textContent = 'Saving your profile…'
      profileStatus.classList.remove('is-error')
      try {
        const fullName = document.getElementById('providerSettingsName').value.trim()
        const phone = document.getElementById('providerSettingsPhone').value.trim()
        const { error } = await client.from('profiles').update({ full_name: fullName, phone }).eq('id', user.id)
        if (error) throw error
        document.getElementById('providerName').textContent = fullName
        document.getElementById('providerSub').textContent = user.email || ''
        document.getElementById('providerAvatar').textContent = fullName.slice(0, 2).toUpperCase()
        const welcomeHeading = document.querySelector('#panel-overview .admin-panel-head h1')
        if (welcomeHeading) welcomeHeading.textContent = `Welcome back, ${fullName.split(' ')[0]}`
        profileStatus.textContent = 'Your provider profile has been saved.'
      } catch (error) {
        profileStatus.textContent = `Could not save your profile: ${error.message}`
        profileStatus.classList.add('is-error')
      } finally {
        submit.disabled = false
      }
    })

    notificationForm.addEventListener('submit', async event => {
      event.preventDefault()
      const submit = notificationForm.querySelector('[type="submit"]')
      const preferences = {}
      document.querySelectorAll('[name="providerNotificationPreference"]').forEach(input => {
        preferences[input.value] = input.checked
      })
      submit.disabled = true
      notificationStatus.textContent = 'Saving your preferences…'
      notificationStatus.classList.remove('is-error')
      try {
        const { error } = await client.from('profiles').update({ notification_preferences: preferences }).eq('id', user.id)
        if (error) throw error
        notificationStatus.textContent = 'Your notification preferences have been saved.'
      } catch (error) {
        notificationStatus.textContent = `Could not save preferences: ${error.message}`
        notificationStatus.classList.add('is-error')
      } finally {
        submit.disabled = false
      }
    })
  }

  function setupRealtime(user) {
    let refreshing = false
    let refreshAgain = false
    const refresh = async () => {
      if (refreshing) {
        refreshAgain = true
        return
      }
      refreshing = true
      do {
        refreshAgain = false
        try {
          await loadData(user)
          render()
        } catch (error) {
          setMessage(`Could not refresh live analytics: ${error.message}`, true)
        }
      } while (refreshAgain)
      refreshing = false
    }

    client.channel(`provider-analytics-${user.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'accommodations',
        filter: `owner_id=eq.${user.id}`
      }, refresh)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'marketplace_items',
        filter: `seller_id=eq.${user.id}`
      }, refresh)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'events',
        filter: `organizer_id=eq.${user.id}`
      }, refresh)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'analytics_events'
      }, refresh)
      .subscribe((status, error) => {
        if (status === 'SUBSCRIBED') {
          hideAnalyticsConnectionAlert()
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          showAnalyticsConnectionAlert(status, error)
        }
      })
  }

  function showPanel(tabName, feedName) {
    let activeFeedName = tabName === 'listings'
      ? feedName || document.querySelector('.type-btn[aria-selected="true"]')?.dataset.feed || ['accommodation', 'marketplace', 'events'].find(canManageSection)
      : null
    if (tabName === 'listings' && activeFeedName && !canManageSection(activeFeedName)) {
      const sectionName = {
        accommodation: 'properties',
        marketplace: 'products and services',
        events: 'events'
      }[activeFeedName]
      setMessage(`This account does not have access to ${sectionName}. Request the section from a CampusAura administrator.`, true)
      activeFeedName = ['accommodation', 'marketplace', 'events'].find(canManageSection)
    }
    const activeTab = [...document.querySelectorAll('.admin-tab')].find(tab =>
      activeFeedName ? tab.dataset.tab === tabName && tab.dataset.feedTarget === activeFeedName : tab.dataset.tab === tabName
    )
    document.querySelectorAll('.admin-tab').forEach(tab => {
      const isActive = tab === activeTab
      tab.classList.toggle('active', isActive)
      tab.setAttribute('aria-selected', String(isActive))
      tab.tabIndex = isActive ? 0 : -1
    })
    document.querySelectorAll('.admin-panel').forEach(panel => {
      const isActive = panel.id === `panel-${tabName}`
      panel.classList.toggle('active', isActive)
      panel.setAttribute('aria-hidden', String(!isActive))
      if (isActive && activeTab) panel.setAttribute('aria-labelledby', activeTab.id)
    })
    if (activeFeedName) showFeed(activeFeedName)
  }

  function showFeed(feedName) {
    if (!canManageSection(feedName)) {
      document.querySelectorAll('.provider-feed').forEach(feed => {
        const isActive = feed.id === `feed-${feedName}`
        feed.style.display = isActive ? 'block' : 'none'
        feed.setAttribute('aria-hidden', String(!isActive))
      })
      document.querySelectorAll('.type-btn').forEach(button => {
        button.classList.remove('active')
        button.setAttribute('aria-selected', 'false')
        button.tabIndex = -1
      })
      return
    }
    document.querySelectorAll('.provider-feed').forEach(feed => {
      const isActive = feed.id === `feed-${feedName}`
      feed.style.display = isActive ? 'block' : 'none'
      feed.setAttribute('aria-hidden', String(!isActive))
    })
    document.querySelectorAll('.type-btn').forEach(button => {
      const isActive = button.dataset.feed === feedName
      button.classList.toggle('active', isActive)
      button.setAttribute('aria-selected', String(isActive))
      button.tabIndex = isActive ? 0 : -1
    })
  }

  function setupTabKeyboardNavigation(tablist, getTabs, activateTab) {
    tablist?.addEventListener('keydown', event => {
      const currentTab = event.target.closest('[role="tab"]')
      if (!currentTab) return
      const tabs = getTabs().filter(tab =>
        !tab.disabled &&
        !tab.hidden &&
        !tab.closest('[hidden]') &&
        getComputedStyle(tab).display !== 'none'
      )
      const currentIndex = tabs.indexOf(currentTab)
      if (currentIndex < 0) return

      const isVertical = tablist.getAttribute('aria-orientation') === 'vertical'
      let nextIndex
      if (event.key === 'Home') {
        nextIndex = 0
      } else if (event.key === 'End') {
        nextIndex = tabs.length - 1
      } else if ((!isVertical && event.key === 'ArrowRight') || (isVertical && event.key === 'ArrowDown')) {
        nextIndex = (currentIndex + 1) % tabs.length
      } else if ((!isVertical && event.key === 'ArrowLeft') || (isVertical && event.key === 'ArrowUp')) {
        nextIndex = (currentIndex - 1 + tabs.length) % tabs.length
      } else {
        return
      }

      event.preventDefault()
      const nextTab = tabs[nextIndex]
      activateTab(nextTab)
      nextTab.focus()
    })
  }

  function setupNavigation() {
    const dashboardTabs = document.getElementById('providerDashboardNav')
    const inventoryTabs = document.querySelector('.provider-type-toggle')
    const getDashboardTabs = () => [...dashboardTabs.querySelectorAll('[role="tab"]')]
    const getInventoryTabs = () => [...inventoryTabs.querySelectorAll('[role="tab"]')]

    getDashboardTabs().forEach(tab => tab.addEventListener('click', () => showPanel(tab.dataset.tab, tab.dataset.feedTarget)))
    getInventoryTabs().forEach(tab => {
      tab.addEventListener('click', () => {
        if (tab.disabled) {
          const sectionName = {
            accommodation: 'properties',
            marketplace: 'products and services',
            events: 'events'
          }[tab.dataset.feed]
          setMessage(`This account does not have access to ${sectionName}. Contact CampusAura support to request access.`, true)
          return
        }
        showPanel('listings', tab.dataset.feed)
      })
    })
    setupTabKeyboardNavigation(dashboardTabs, getDashboardTabs, tab => showPanel(tab.dataset.tab, tab.dataset.feedTarget))
    setupTabKeyboardNavigation(inventoryTabs, getInventoryTabs, tab => showPanel('listings', tab.dataset.feed))

    document.querySelectorAll('[data-tab-target]').forEach(button => button.addEventListener('click', () => {
      showPanel(button.dataset.tabTarget, button.dataset.feedTarget)
    }))
    const initialFeed = ['accommodation', 'marketplace', 'events'].find(canManageSection)
    if (initialFeed) showFeed(initialFeed)
  }

  async function init() {
    if (!client) { setMessage('Supabase is unavailable.', true); return }
    const { data: { session } } = await client.auth.getSession()
    if (!session) { window.location.href = 'auth.html'; return }
    const { data: profile, error: profileError } = await client
      .from('profiles')
      .select('full_name, phone, role, requested_role, verification_status, rejection_reason, account_status, provider_listing_access, notification_preferences')
      .eq('id', session.user.id)
      .single()
    const isAdmin = profile?.role === 'admin'
    const isProvider = profile?.role === 'provider' || profile?.requested_role === 'provider'
    if (profile?.account_status === 'frozen' && !isAdmin) {
      window.location.replace('account-frozen.html')
      return
    }
    if (profileError || !profile || (!isAdmin && !isProvider)) {
      document.querySelector('.admin-main').innerHTML = `
        <section class="admin-card provider-access-blocked">
          <span class="provider-kicker">Provider access</span>
          <h1>Approval required</h1>
          <p>Your provider application must be approved by an administrator before you can access this workspace.</p>
          <a class="btn btn-primary" href="index.html">Return to CampusAura</a>
        </section>
      `
      return
    }
    providerApproved = isAdmin || profile.verification_status === 'approved'
    providerIsAdmin = isAdmin
    providerListingAccess = Array.isArray(profile.provider_listing_access) ? profile.provider_listing_access : null
    document.querySelectorAll('[data-provider-section]').forEach(element => {
      const allowed = canManageSection(element.dataset.providerSection)
      if (element.classList.contains('type-btn')) {
        element.disabled = !allowed
        element.setAttribute('aria-disabled', String(!allowed))
        if (!allowed) element.title = 'This section is not enabled for your account'
      } else {
        element.hidden = !allowed
      }
    })
    const canManageAccommodation = canManageSection('accommodation')
    const canManageMarketplace = canManageSection('marketplace')
    const canManageEvents = canManageSection('events')
    document.getElementById('formAccom').hidden = !providerApproved || !canManageAccommodation
    document.getElementById('accommodationScopeNotice').hidden = canManageAccommodation
    document.getElementById('formMarket').hidden = !providerApproved || !canManageMarketplace
    document.getElementById('marketplaceScopeNotice').hidden = canManageMarketplace
    document.getElementById('formEvent').hidden = !providerApproved || !canManageEvents
    document.getElementById('eventsScopeNotice').hidden = canManageEvents
    document.getElementById('accomTable').closest('.admin-card').hidden =
      !providerApproved || !canManageAccommodation
    document.getElementById('marketTable').closest('.admin-card').hidden =
      !providerApproved || !canManageMarketplace
    document.getElementById('providerEventTable').closest('.admin-card').hidden =
      !providerApproved || !canManageEvents
    const disabledSectionLabels = [
      !canManageAccommodation ? 'Properties' : null,
      !canManageMarketplace ? 'Products & services' : null,
      !canManageEvents ? 'Events' : null
    ].filter(Boolean)
    const accessFeedback = document.getElementById('providerSectionAccessFeedback')
    if (disabledSectionLabels.length) {
      accessFeedback.textContent = `Inactive for this account: ${disabledSectionLabels.join(', ')}.`
    } else {
      accessFeedback.textContent = 'All section access is enabled for this account.'
    }
    const verificationBadge = document.getElementById('providerVerificationBadge')
    verificationBadge.textContent = providerApproved
      ? 'Approved'
      : profile.verification_status === 'pending'
        ? 'Under review'
        : profile.verification_status === 'rejected'
          ? 'Review needed'
          : 'Approval needed'
    verificationBadge.classList.toggle('is-verified', providerApproved)
    verificationBadge.classList.toggle('is-unverified', !providerApproved)
    verificationBadge.title = providerApproved ? 'Your provider account has been approved.' : 'Provider approval is required to verify this account.'
    if (!providerApproved) {
      document.body.classList.add('provider-readonly')
      document.getElementById('providerApprovalBanner').hidden = false
      document.getElementById('providerToolsLocked').hidden = false
      const status = profile.verification_status
      document.getElementById('providerApprovalTitle').textContent = status === 'rejected' ? 'Provider approval not granted' : 'Your dashboard is available while we review your application'
      document.getElementById('providerApprovalMessage').textContent = status === 'rejected'
        ? 'Your provider application was not approved. Contact CampusAura support for next steps. Listing actions remain locked.'
        : 'You can explore your dashboard while we review your application. If you have not already, upload a government-issued photo ID, such as a national ID or passport. Creating or changing listings unlocks after approval.'
      if (status === 'rejected') {
        const action = document.getElementById('providerVerificationAction')
        action.href = 'contact.html'
        action.textContent = 'Contact CampusAura'
      }
    }
    const name = profile.full_name || session.user.user_metadata?.full_name || session.user.email
    const displayName = name || 'Provider'
    document.getElementById('providerName').textContent = displayName
    document.getElementById('providerSub').textContent = session.user.email
    const isEventOrganizer = providerListingAccess?.length === 1 && providerListingAccess[0] === 'events'
    document.getElementById('providerRoleChip').textContent = isEventOrganizer ? 'Events organizer' : 'Provider account'
    document.getElementById('providerAvatar').textContent = displayName.slice(0, 2).toUpperCase()
    document.getElementById('settingsAccountType').value = isEventOrganizer
      ? 'Events organizer'
      : providerListingAccess?.includes('accommodation') && providerListingAccess.includes('marketplace')
        ? 'Property owner and seller'
        : providerListingAccess?.includes('accommodation')
          ? 'Property owner'
          : providerListingAccess?.includes('marketplace')
            ? 'Seller / service provider'
            : 'Administrator'
    const welcomeHeading = document.querySelector('#panel-overview .admin-panel-head h1')
    if (welcomeHeading) {
      welcomeHeading.textContent = `Welcome back, ${displayName.split(' ')[0]} 👋`
    }
    const sectionsSubtitle = document.querySelector('#panel-overview .admin-panel-head .section-subtitle')
    if (sectionsSubtitle) {
      const availableSections = providerListingAccess || ['accommodation', 'marketplace']
      const sectionLabels = availableSections.map(section => ({
        accommodation: 'properties',
        marketplace: 'products and services',
        events: 'events'
      }[section]))
      sectionsSubtitle.textContent = isEventOrganizer
        ? 'Manage your campus events. Event submissions are reviewed before publishing.'
        : `Manage your ${sectionLabels.join(' and ')} listings. Contact an administrator to add another section.`
    }
    try {
      await loadData(session.user)
      render()
      setupProviderGallery()
      setupNavigation()
      if (providerApproved) {
        setupForms(session.user)
        setupActions(session.user)
        setupListingEditor(session.user)
      }
      setupSignOut()
      setupProviderSettings(session.user, profile)
      setupAnalyticsConnectionAlert()
      setupRealtime(session.user)
    }
    catch (error) { setMessage(`Could not load provider data: ${error.message}`, true) }
  }

  document.addEventListener('DOMContentLoaded', init)
})()
