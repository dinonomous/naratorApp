import { scraperConfig } from '~/core/config'
import type { ChapterSource } from '../types'
import { getComizyChapterImageUrls } from './api'

export const comizySource: ChapterSource = {
  id: 'comizy',
  name: 'Comizy',
  getChapterImageUrls: (url) => getComizyChapterImageUrls(url, scraperConfig.userAgent),
}
