import { ResumeCueAPI } from '../shared/types'

declare global {
  interface Window {
    resumeCue: ResumeCueAPI
    api: ResumeCueAPI
  }
}
