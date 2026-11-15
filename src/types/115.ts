export interface U115QrTokenData {
  uid: string;
  time: number;
  sign: string;
}

export interface U115QrTokenResponse {
  state: number;
  code: number;
  message: string;
  data: U115QrTokenData;
}

export interface U115QrStatusData {
  status: number; // 0: waiting, 1: scanned, 2: confirmed, -1: expired/canceled
  msg?: string;
  version?: string;
}

export interface U115QrStatusResponse {
  state: number;
  code: number;
  message: string;
  data: U115QrStatusData;
}

export interface U115QrLoginResponse {
  state: number;
  code: number;
  message?: string;
  data?: {
    user_id: number;
    user_name: string;
    cookie: Record<string, string>;
  };
}

export interface U115UserInfo {
  user_name: string;
  user_id?: number;
  face?: string;
}

export interface U115NavResponse {
  state: boolean;
  data?: U115UserInfo;
  message?: string;
}

export interface U115FileItem {
  cid?: string | number;
  fid?: string | number;
  pid?: string | number;
  n: string;
  p?: string | number;
  s?: number;
  pc?: string;
}

export interface U115FileListResponse {
  state: boolean;
  data?: U115FileItem[];
  count?: number;
  errNo?: number;
  error?: string;
}

export interface U115AddDirResponse {
  state: boolean;
  cid?: string | number;
  file_name?: string;
  errNo?: number;
  error?: string;
}

export interface U115OfflineTaskResponse {
  state: boolean;
  error_msg?: string;
  errcode?: string | number;
  result?: any;
}
