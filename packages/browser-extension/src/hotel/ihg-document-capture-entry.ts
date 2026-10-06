import {ihgDocumentCaptureMain} from './ihg-document-capture.js';

// This bundle is inert unless an owned IHG tab was explicitly armed with the
// exact expiring sessionStorage marker before navigation.
ihgDocumentCaptureMain();
