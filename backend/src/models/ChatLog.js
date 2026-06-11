const mongoose = require('mongoose');

const ChatLogSchema = new mongoose.Schema({
  projectId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project',
    required: [true, 'Project ID is required'],
  },
  role: {
    type: String,
    required: [true, 'Role is required'],
    enum: ['user', 'assistant', 'system'],
  },
  content: {
    type: String,
    required: [true, 'Message content is required'],
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
});

// Index for efficient querying of chat history by project
ChatLogSchema.index({ projectId: 1, timestamp: 1 });

module.exports = mongoose.model('ChatLog', ChatLogSchema);
