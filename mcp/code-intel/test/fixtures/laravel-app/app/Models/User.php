<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class User extends Model
{
    protected array $fillable = ['name'];

    public function posts()
    {
        return $this->hasMany(Post::class);
    }
}
