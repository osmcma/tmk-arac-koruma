require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;

const app = express();
const PORT = process.env.PORT || 3000;

const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

// Cloudinary Yapılandırması
const hasCloudinaryConfig = Boolean(cloudName && apiKey && apiSecret);

if (hasCloudinaryConfig) {
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret
  });
}

// Dosya Yükleme (Telefon / Bilgisayar -> Bellek -> Cloudinary)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Lütfen yalnızca geçerli bir görsel dosyası seçin.'));
    }
  }
});

function uploadBufferToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'tmk-arac-koruma/products',
        resource_type: 'image'
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    stream.end(buffer);
  });
}

// Middleware'ler
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// 1. Ürün Şeması
const productSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  category: { type: String, required: true, trim: true }, // PPF Ürünleri, Cam Filmleri, vb.
  description: { type: String, required: true, trim: true },
  image: { type: String, required: true }, // Cloudinary URL veya görsel linki
  imagePublicId: { type: String, default: '' }, // Silme sırasında Cloudinary temizliği için
  createdAt: { type: Date, default: Date.now }
});
const Product = mongoose.model('Product', productSchema);

// 2. Garanti Şeması
const warrantySchema = new mongoose.Schema({
  plate: { type: String, required: true, uppercase: true, trim: true },
  warrantyCode: { type: String, required: true, uppercase: true, trim: true },
  brand: { type: String, required: true, trim: true },
  model: { type: String, required: true, trim: true },
  productApplied: { type: String, required: true, trim: true },
  startDate: { type: String, required: true, trim: true },
  endDate: { type: String, required: true, trim: true },
  dealerName: { type: String, default: 'TMK Merkez Uygulama', trim: true },
  createdAt: { type: Date, default: Date.now }
});
const Warranty = mongoose.model('Warranty', warrantySchema);

// Basit Yetkilendirme Kontrolü
const checkAuth = (req, res, next) => {
  const token = req.headers['authorization'];
  const expectedToken = Buffer.from(`${process.env.ADMIN_USER}:${process.env.ADMIN_PASS}`).toString('base64');
  if (token === expectedToken) {
    next();
  } else {
    res.status(401).json({ success: false, message: 'Yetkisiz erişim! Lütfen tekrar giriş yapın.' });
  }
};

// --- API ROTALARI ---

// Admin / Bayi Girişi
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (username === process.env.ADMIN_USER && password === process.env.ADMIN_PASS) {
    const token = Buffer.from(`${username}:${password}`).toString('base64');
    res.json({ success: true, token });
  } else {
    res.status(401).json({ success: false, message: 'Kullanıcı adı veya şifre hatalı!' });
  }
});

// Tüm Ürünleri Getir
app.get('/api/products', async (req, res) => {
  try {
    const products = await Product.find().sort({ createdAt: -1 });
    res.json({ success: true, products });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Yeni Ürün Ekle (Sadece Admin - Dosya veya URL/Base64 destekli)
app.post('/api/products', checkAuth, (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'Görsel yüklenemedi.' });
    }
    next();
  });
}, async (req, res) => {
  try {
    const { title, category, description } = req.body;
    let imageUrl = typeof req.body.image === 'string' ? req.body.image.trim() : '';
    let imagePublicId = '';

    if (!title || !category || !description) {
      return res.status(400).json({ success: false, message: 'Lütfen başlık, kategori ve açıklama alanlarını doldurun.' });
    }

    // Telefon/bilgisayardan dosya seçildiyse Cloudinary'ye yükle
    if (req.file) {
      if (!hasCloudinaryConfig) {
        return res.status(500).json({
          success: false,
          message: 'Cloudinary ayarları eksik. Lütfen .env dosyasındaki CLOUDINARY_* bilgilerini doldurun.'
        });
      }
      const uploaded = await uploadBufferToCloudinary(req.file.buffer);
      imageUrl = uploaded.secure_url;
      imagePublicId = uploaded.public_id;
    }

    if (!imageUrl) {
      return res.status(400).json({ success: false, message: 'Lütfen bir görsel dosyası seçin.' });
    }

    const newProduct = new Product({
      title,
      category,
      description,
      image: imageUrl,
      imagePublicId
    });
    await newProduct.save();
    res.json({ success: true, product: newProduct });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Ürün Sil (Sadece Admin)
app.delete('/api/products/:id', checkAuth, async (req, res) => {
  try {
    const deleted = await Product.findByIdAndDelete(req.params.id);
    if (deleted && deleted.imagePublicId && hasCloudinaryConfig) {
      cloudinary.uploader.destroy(deleted.imagePublicId).catch(() => {});
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Canlı Garanti Sorgulama (Müşteri Tarafı)
app.post('/api/warranty/check', async (req, res) => {
  try {
    const { plate, warrantyCode } = req.body;
    if (!plate || !warrantyCode) {
      return res.status(400).json({ success: false, message: 'Lütfen plaka ve garanti numarasını girin.' });
    }
    const cleanPlate = plate.replace(/\s+/g, '').toUpperCase();
    const cleanCode = warrantyCode.trim().toUpperCase();

    const record = await Warranty.findOne({ plate: cleanPlate, warrantyCode: cleanCode });
    if (!record) {
      return res.status(404).json({ success: false, message: 'Girilen plaka ve garanti numarasına ait aktif kayıt bulunamadı.' });
    }
    res.json({ success: true, warranty: record });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Tüm Garantileri Listele (Sadece Admin)
app.get('/api/warranties', checkAuth, async (req, res) => {
  try {
    const warranties = await Warranty.find().sort({ createdAt: -1 });
    res.json({ success: true, warranties });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Yeni Garanti Kaydı Ekle (Sadece Admin)
app.post('/api/warranties', checkAuth, async (req, res) => {
  try {
    const { plate, warrantyCode, brand, model, productApplied, startDate, endDate, dealerName } = req.body;
    const cleanPlate = plate.replace(/\s+/g, '').toUpperCase();
    const newWarranty = new Warranty({
      plate: cleanPlate,
      warrantyCode: warrantyCode.trim().toUpperCase(),
      brand,
      model,
      productApplied,
      startDate,
      endDate,
      dealerName: dealerName || 'TMK Merkez Uygulama'
    });
    await newWarranty.save();
    res.json({ success: true, warranty: newWarranty });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Garanti Kaydı Sil (Sadece Admin)
app.delete('/api/warranties/:id', checkAuth, async (req, res) => {
  try {
    await Warranty.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Sayfa Yönlendirmeleri
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// MongoDB Atlas Bağlantısı ve Sunucuyu Başlatma
mongoose.connection.on('error', (err) => {
  console.error('❌ MongoDB bağlantı hatası:', err.message);
});

mongoose.connect(process.env.MONGO_URI)
  .then(() => {
    console.log('✅ TMK Araç Koruma MongoDB Atlas bağlantısı başarılı!');
    app.listen(PORT, () => {
      console.log(`🚀 TMK Araç Koruma sunucusu http://localhost:${PORT} adresinde çalışıyor`);
    });
  })
  .catch((err) => {
    console.error('❌ İlk MongoDB bağlantısı kurulamadı:', err.message);
    process.exit(1);
  });