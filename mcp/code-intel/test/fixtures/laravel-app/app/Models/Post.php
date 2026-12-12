<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Post extends Model
{
    protected $table = 'blog_posts';

    protected array $fillable = ['title'];

    public function user()
    {
        return $this->belongsTo(User::class);
    }
}
