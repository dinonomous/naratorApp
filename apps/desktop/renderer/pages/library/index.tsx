import { useEffect } from 'react'
import { useRouter } from 'next/router'

/** `/library` has no page of its own: the library is the home page's series list. */
export default function LibraryIndex() {
  const router = useRouter()
  useEffect(() => {
    void router.replace('/home')
  }, [router])
  return null
}
